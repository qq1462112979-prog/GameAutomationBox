import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ChevronUp,
  FolderOpen,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
} from "lucide-react";
import * as apiClient from "../../api/client.js";
import {
  ApiError,
  deleteGame,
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
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { GameIcon, type GameIconLoadStatus } from "../../lib/icons.js";
import { configStore, useSettings } from "../../store/index.js";
import { ModalShell, useConfirm, useToast } from "../overlay/index.js";
import { getOverlayLockCount } from "../overlay/overlayLock.js";
import { usePresence } from "../overlay/overlayPresence.js";
import {
  describeError,
  Field,
  InlinePairGrid,
  SectionGroup,
} from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabTabs,
  OpticalInput,
  ScrollEdgeFade,
  VerticalAnchorNav,
  type GabTabItem,
  type VerticalAnchorNavItem,
} from "../ui/index.js";
import { AutoSaveStatusIndicator } from "./AutoSaveStatus.js";
import {
  createDefaultCustomPolicy,
  readCustomPolicyForm,
  toCustomPolicyConfig,
  type CustomPolicyForm,
} from "./CustomPolicyEditor.js";
import {
  PolicySectionBlock,
  WindowSectionBlock,
} from "./PolicyAndWindowSection.js";
import {
  createDefaultWindowControl,
  createEmptyGame,
  getPlatformLabel,
  getProcessPolicyLabel,
  normalizeProcessNames,
} from "./toolsConstants.js";

type GameSection = "basic" | "policy" | "window";

const GAME_SECTIONS: readonly (VerticalAnchorNavItem & {
  id: GameSection;
})[] = [
  { id: "basic", label: "基本信息与平台入口" },
  { id: "policy", label: "默认启停策略" },
  { id: "window", label: "默认窗口控制" },
];

export interface GameModalProps {
  open: boolean;
  initialGame: GameEntry | null;
  /** `"modal"` renders in a Liquid Glass dialog (default, used for create); `"inline"` renders as a downward-expanding cover sheet. */
  presentation?: "modal" | "inline";
  onSaved?: (savedGame: GameEntry) => void;
  onDeleted?: (deletedGameId: string) => void;
  onClose: () => void;
}

const PLATFORM_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "emulator", label: "安卓模拟器" },
  { id: "pc", label: "PC 客户端" },
];

function parseEmulatorIndex(raw: string): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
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
    // Partial client mocks stay graceful.
  }
  return "";
}

function deriveExeProcessName(path: string): string {
  if (!path.toLowerCase().endsWith(".exe")) return "";
  const sepIdx = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return sepIdx >= 0 ? path.slice(sepIdx + 1).trim() : path.trim();
}

/**
 * Create / edit `GameEntry` modal backed by `ModalShell` with ONE unified draft state.
 * Embeds controlled `<GameWindowPanel>` (receiving live draft `platform`) and shared
 * `<CustomPolicyEditor>` so all fields commit atomically with zero split-brain save races.
 */
export function GameModal({
  open,
  initialGame,
  presentation = "modal",
  onSaved,
  onDeleted,
  onClose,
}: GameModalProps) {
  const idPrefix = useId();
  const formId = `${idPrefix}-form`;
  const nameId = `${idPrefix}-name`;
  const execPathId = `${idPrefix}-exec-path`;
  const emuDirId = `${idPrefix}-emu-dir`;
  const emuIndexId = `${idPrefix}-emu-index`;
  const adbAddressId = `${idPrefix}-adb-address`;
  const androidPackageId = `${idPrefix}-android-package`;
  const processNamesId = `${idPrefix}-process-names`;

  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const packageSeqRef = useRef(0);
  const probeSeqRef = useRef(0);

  const toast = useToast();
  const confirm = useConfirm();
  const settings = useSettings();

  const isEdit = initialGame !== null;

  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<GamePlatform>("emulator");
  const [gameExecPath, setGameExecPath] = useState("");
  const [emulatorDir, setEmulatorDir] = useState("");
  const [emulatorIndexText, setEmulatorIndexText] = useState("0");
  const [androidPackage, setAndroidPackage] = useState("");
  const [adbAddress, setAdbAddress] = useState("");
  const [processNamesText, setProcessNamesText] = useState("");
  const [processPolicy, setProcessPolicy] =
    useState<ProcessControlPolicy>("standard");
  const [customPolicy, setCustomPolicy] = useState<CustomPolicyForm>(() =>
    createDefaultCustomPolicy("emulator")
  );
  const [windowControl, setWindowControl] = useState<WindowControlConfig>(() =>
    createDefaultWindowControl()
  );

  const [previewRev, setPreviewRev] = useState(0);
  const [iconLoadStatus, setIconLoadStatus] =
    useState<GameIconLoadStatus | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pickingExec, setPickingExec] = useState(false);
  const [pickingEmuDir, setPickingEmuDir] = useState(false);
  const [scanningPackages, setScanningPackages] = useState(false);
  const [packageResult, setPackageResult] =
    useState<EmulatorPackagesResponse | null>(null);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [probingProcesses, setProbingProcesses] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeProcessesResponse | null>(
    null
  );
  const [probeError, setProbeError] = useState<string | null>(null);

  const skipAutoSaveRef = useRef(true);
  const immediateSaveRef = useRef(false);
  const lastSavedRef = useRef<GameEntry | null>(initialGame);

  const buildPayload = useCallback((): GameEntry => {
    const base = initialGame
      ? { ...createEmptyGame(platform), ...initialGame }
      : createEmptyGame(platform);
    return {
      ...base,
      id: initialGame?.id ?? base.id,
      name: name.trim(),
      platform,
      icon_key: initialGame?.icon_key ?? base.icon_key ?? "generic",
      game_exec_path: gameExecPath.trim(),
      emulator_dir: emulatorDir.trim(),
      emulator_index: parseEmulatorIndex(emulatorIndexText),
      android_package: androidPackage.trim(),
      adb_address: adbAddress.trim(),
      game_process_names: normalizeProcessNames(processNamesText),
      process_policy: processPolicy,
      policy_custom_config: toCustomPolicyConfig(customPolicy),
      window_control: windowControl,
      enabled: base.enabled ?? true,
    };
  }, [
    adbAddress,
    androidPackage,
    customPolicy,
    emulatorDir,
    emulatorIndexText,
    gameExecPath,
    initialGame,
    name,
    platform,
    processNamesText,
    processPolicy,
    windowControl,
  ]);

  const initialGameRef = useRef<GameEntry | null>(initialGame);
  initialGameRef.current = initialGame;
  const initialGameId = initialGame?.id ?? null;

  const [activeSection, setActiveSection] = useState<GameSection>("basic");
  const [arrivedSection, setArrivedSection] = useState<GameSection | null>(null);
  const sectionRefs = useRef<Record<GameSection, HTMLDivElement | null>>({
    basic: null,
    policy: null,
    window: null,
  });
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSpyLockUntilRef = useRef(0);
  const arriveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (arriveTimerRef.current !== null) {
        window.clearTimeout(arriveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (presentation !== "inline" || !open) return;
    setActiveSection("basic");
    setArrivedSection(null);
    const bodyEl = bodyScrollRef.current;
    if (bodyEl) bodyEl.scrollTop = 0;

    if (!bodyEl) return;
    let rafId: number | null = null;

    const evaluateActive = () => {
      rafId = null;
      if (performance.now() < scrollSpyLockUntilRef.current) return;
      const nearBottom =
        bodyEl.scrollHeight > bodyEl.clientHeight + 24 &&
        bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 24;
      if (nearBottom) {
        setActiveSection("window");
        return;
      }
      const threshold = bodyEl.getBoundingClientRect().top + 48;
      let current: GameSection = "basic";
      for (const item of GAME_SECTIONS) {
        const el = sectionRefs.current[item.id];
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = item.id;
        }
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };

    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluateActive);
    };

    bodyEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      bodyEl.removeEventListener("scroll", handleScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [presentation, open, initialGameId]);

  const handleSelectSection = useCallback((id: string) => {
    const sectionId = id as GameSection;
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
      (document.documentElement.getAttribute("data-optical-reduced") === "true" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    scrollSpyLockUntilRef.current = performance.now() + (reduced ? 120 : 580);

    const bodyEl = bodyScrollRef.current;
    if (
      bodyEl &&
      bodyEl.scrollHeight > bodyEl.clientHeight + 2 &&
      typeof bodyEl.scrollTo === "function"
    ) {
      const containerRect = bodyEl.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(
        0,
        bodyEl.scrollTop + (targetRect.top - containerRect.top) - 8
      );
      bodyEl.scrollTo({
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

  const {
    schedule: scheduleGameSave,
    flush: flushGameSave,
    cancel: cancelGameSave,
    status: gameSaveStatus,
    errorMessage: gameSaveError,
    clearStatus: clearGameSaveStatus,
  } = useAutoSave<GameEntry>({
    save: async (payload, ctx) => {
      const prevSaved = lastSavedRef.current;
      const response = await saveGame(payload);
      if (!response.success) throw new Error("保存游戏失败");
      const saved = response.game ?? payload;
      const iconSourceChanged =
        !prevSaved ||
        (prevSaved.platform ?? "") !== (saved.platform ?? "") ||
        (prevSaved.game_exec_path ?? "") !== (saved.game_exec_path ?? "") ||
        (prevSaved.emulator_dir ?? "") !== (saved.emulator_dir ?? "") ||
        (prevSaved.android_package ?? "") !== (saved.android_package ?? "");
      configStore.upsertGame(saved);
      if (iconSourceChanged) {
        configStore.bumpGameIconRevision();
      }
      if (!ctx.isLatest()) return;
      lastSavedRef.current = saved;
      onSaved?.(saved);
    },
    debounceMs: 450,
    rollbackOnValidationError: false,
    validate: (payload) =>
      !(payload.name ?? "").trim() ? "请输入游戏名称" : null,
    onRollback: () => {
      const rollback = lastSavedRef.current;
      if (!rollback) return;
      setName(rollback.name ?? "");
      setPlatform(rollback.platform === "pc" ? "pc" : "emulator");
      setGameExecPath(rollback.game_exec_path ?? "");
      setEmulatorDir(rollback.emulator_dir ?? "");
      setEmulatorIndexText(String(rollback.emulator_index ?? 0));
      setAndroidPackage(rollback.android_package ?? "");
      setAdbAddress(rollback.adb_address ?? "");
      setProcessNamesText(
        normalizeProcessNames(rollback.game_process_names ?? []).join(", ")
      );
      setProcessPolicy(rollback.process_policy ?? "standard");
      setCustomPolicy(
        readCustomPolicyForm(
          rollback.policy_custom_config,
          rollback.game_process_names ?? []
        )
      );
      setWindowControl({
        ...createDefaultWindowControl(),
        ...(rollback.window_control ?? {}),
      });
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "保存游戏失败",
        description: describeError(err, "保存游戏失败"),
      });
    },
  });

  // Hydrate unified draft only when opening or switching target game ID.
  // Never re-hydrate on in-place store updates of the same game (prevents sync flicker & typing loss).
  useEffect(() => {
    if (!open) {
      cancelGameSave();
      return;
    }
    cancelGameSave();
    const targetGame = initialGameRef.current;
    skipAutoSaveRef.current = true;
    clearGameSaveStatus();
    lastSavedRef.current = targetGame;
    const base = targetGame ?? createEmptyGame("emulator");
    const basePlatform: GamePlatform =
      base.platform === "pc" ? "pc" : "emulator";
    const indexValue = Number(base.emulator_index);
    setName(base.name ?? "");
    setPlatform(basePlatform);
    setGameExecPath(base.game_exec_path ?? "");
    setEmulatorDir(base.emulator_dir ?? "");
    setEmulatorIndexText(
      String(
        Number.isFinite(indexValue) ? Math.max(0, Math.trunc(indexValue)) : 0
      )
    );
    setAndroidPackage(base.android_package ?? "");
    setAdbAddress(base.adb_address ?? "");
    setProcessNamesText(
      normalizeProcessNames(base.game_process_names ?? []).join(", ")
    );
    setProcessPolicy(base.process_policy ?? "standard");
    setCustomPolicy(
      readCustomPolicyForm(
        base.policy_custom_config,
        base.game_process_names ?? []
      )
    );
    setWindowControl({
      ...createDefaultWindowControl(),
      ...(base.window_control ?? {}),
    });
    setPreviewRev(0);
    setIconLoadStatus(null);
    setError(null);
    setSaving(false);
    setDeleting(false);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialGameId]);

  // Auto-save edits on existing games (new game creation stays explicit).
  useEffect(() => {
    if (!open || !isEdit) return;
    if (skipAutoSaveRef.current) {
      skipAutoSaveRef.current = false;
      return;
    }
    const immediate = immediateSaveRef.current;
    immediateSaveRef.current = false;
    const payload = buildPayload();
    if (immediate) {
      void flushGameSave(payload);
    } else {
      scheduleGameSave(payload);
    }
  }, [
    adbAddress,
    androidPackage,
    buildPayload,
    customPolicy,
    emulatorDir,
    emulatorIndexText,
    flushGameSave,
    gameExecPath,
    isEdit,
    name,
    open,
    platform,
    processNamesText,
    processPolicy,
    scheduleGameSave,
    windowControl,
  ]);

  // Debounced live icon preview refresh.
  useEffect(() => {
    if (!open) return;
    setIconLoadStatus(null);
    const timer = window.setTimeout(() => {
      setPreviewRev((prev) => prev + 1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, gameExecPath, androidPackage, emulatorDir, platform]);

  // Settle cached icon preview status.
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

  useEffect(() => {
    if (open) return;
    packageSeqRef.current += 1;
    probeSeqRef.current += 1;
  }, [open]);

  const busy = saving || deleting;
  const normalizedProcesses = normalizeProcessNames(processNamesText);
  const processKeySet = new Set(
    normalizedProcesses.map((item) => item.toLowerCase())
  );
  const trimmedExecPath = gameExecPath.trim();
  const trimmedPackage = androidPackage.trim();
  const trimmedEmuDir = emulatorDir.trim();
  const parsedEmuIndex = parseEmulatorIndex(emulatorIndexText);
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

  const handlePlatformChange = (next: GamePlatform) => {
    immediateSaveRef.current = true;
    if (next !== platform) {
      setCustomPolicy((prev) => ({
        ...prev,
        preStartEmulator: next === "emulator",
      }));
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
      setError(describeError(err, "选择文件失败"));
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
      setError(describeError(err, "选择目录失败"));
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
      setPackageError(describeError(err, "扫描包名失败"));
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
      setProbeError(describeError(err, "探测候选进程失败"));
    } finally {
      if (probeSeqRef.current === seq) {
        setProbingProcesses(false);
      }
    }
  };

  const handleProcessNamesBlur = () => {
    const joined = normalizeProcessNames(processNamesText).join(", ");
    if (joined !== processNamesText) {
      immediateSaveRef.current = true;
      setProcessNamesText(joined);
    }
  };

  const handleToggleProcess = (rawName: string) => {
    const cleaned = rawName.trim();
    if (!cleaned) return;
    immediateSaveRef.current = true;
    const current = normalizeProcessNames(processNamesText);
    const exists = current.some(
      (item) => item.toLowerCase() === cleaned.toLowerCase()
    );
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
      policy_custom_config: toCustomPolicyConfig(customPolicy),
      window_control: windowControl,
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
      configStore.bumpGameIconRevision();
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: isEdit ? "游戏已更新" : "游戏已创建",
        description: savedGame.name || savedGame.id,
      });
      onSaved?.(savedGame);
      onClose();
    } catch (err: unknown) {
      setError(describeError(err, "保存游戏失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGame = async () => {
    if (!initialGame || busy) return;
    const targetName = initialGame.name || initialGame.id;
    const needConfirm = settings.confirm_before_delete !== false;
    if (needConfirm) {
      const confirmed = await confirm({
        title: "删除游戏条目？",
        description: `确定删除游戏「${targetName}」？该游戏关联的流程将保留并移入「未归类脚本」。`,
        details: [
          `平台：${getPlatformLabel(initialGame.platform)}`,
          `默认启停策略：${getProcessPolicyLabel(initialGame.process_policy)}`,
        ],
        confirmLabel: "删除游戏",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    cancelGameSave();
    setDeleting(true);
    setError(null);
    try {
      const res = await deleteGame(initialGame.id, false);
      if (res.success === false) {
        const errMsg = res.error || "服务端未确认删除结果";
        setError(errMsg);
        toast.push({
          tone: "error",
          title: "删除游戏失败",
          description: errMsg,
        });
        return;
      }
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: "游戏已删除",
        description: `关联流程已移入「未归类脚本」：${targetName}`,
      });
      onDeleted?.(initialGame.id);
      onClose();
    } catch (err: unknown) {
      const isConflict = err instanceof ApiError && err.status === 409;
      const errMsg = isConflict
        ? err.message || "该游戏下仍有正在运行的流程，请先停止后再删除"
        : describeError(err, "删除游戏失败");
      setError(errMsg);
      toast.push({
        tone: "error",
        title: isConflict ? "无法删除：存在运行中的流程" : "删除游戏失败",
        description: errMsg,
      });
    } finally {
      setDeleting(false);
    }
  };

  const inlinePresence = usePresence(
    presentation === "inline" ? open : false,
    360
  );
  const [inlineSettled, setInlineSettled] = useState(false);

  useEffect(() => {
    if (presentation !== "inline" || !open || !inlinePresence.visible) {
      setInlineSettled(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setInlineSettled(true);
    }, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [presentation, open, inlinePresence.visible]);

  useEffect(() => {
    if (presentation !== "inline" || !open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy || getOverlayLockCount() > 0) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [presentation, open, busy, onClose]);

  const footerContent = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {isEdit ? (
          <GabButton
            size="sm"
            variant="danger"
            onClick={() => void handleDeleteGame()}
            disabled={busy}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {deleting ? "删除中…" : "删除游戏"}
          </GabButton>
        ) : null}
        {error || gameSaveError ? (
          <span
            className="optical-field-error min-w-0 flex-1 truncate text-xs"
            role="alert"
            title={error ?? gameSaveError ?? undefined}
          >
            {error ?? gameSaveError}
          </span>
        ) : null}
        {isEdit ? (
          <AutoSaveStatusIndicator
            status={gameSaveStatus}
            errorMessage={gameSaveError}
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <GabButton
          size="md"
          variant="ghost"
          onClick={onClose}
          disabled={busy}
        >
          {presentation === "inline" ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              收起编辑
            </>
          ) : isEdit ? (
            "关闭"
          ) : (
            "取消"
          )}
        </GabButton>
        {!isEdit ? (
          <GabButton
            type="submit"
            form={formId}
            size="md"
            variant="primary"
            disabled={busy}
          >
            {saving ? "创建中…" : "创建游戏"}
          </GabButton>
        ) : null}
      </div>
    </div>
  );

  const isInline = presentation === "inline";
  const formContent = (
      <form
        id={formId}
        onSubmit={
          isEdit
            ? (event) => event.preventDefault()
            : handleSubmit
        }
        noValidate
        className="optical-section-scope space-y-8"
      >
        <div
          ref={(node) => {
            sectionRefs.current.basic = node;
          }}
          data-waterfall-section="basic"
          data-arrived={arrivedSection === "basic" ? "true" : undefined}
          className="gab-waterfall-section scroll-mt-2"
        >
        <SectionGroup
          indexed
          title="基本信息与平台入口"
          actions={
            isInline ? (
              <GabButton
                size="sm"
                variant="ghost"
                iconOnly
                onClick={onClose}
                disabled={busy}
                aria-label="收起游戏编辑"
                title="收起游戏编辑"
              >
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              </GabButton>
            ) : undefined
          }
          bodyClassName="space-y-4"
        >
          <InlinePairGrid density="default">
            <Field
              label="游戏名称"
              htmlFor={nameId}
              required
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
            >
              <OpticalInput
                id={nameId}
                type="text"
                surface="z2"
                aria-label="游戏名称 (name)"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
                disabled={busy}
                required
                autoComplete="off"
                placeholder="例如 命运-冠位指定 (FGO)"
                className="text-xs"
              />
            </Field>

            <Field
              label="运行平台"
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
            >
              <GabTabs
                items={PLATFORM_TAB_ITEMS}
                value={platform}
                onChange={(id) => handlePlatformChange(id as GamePlatform)}
                variant="segmented"
                size="sm"
                ariaLabel="运行平台"
              />
            </Field>

            {platform === "pc" ? (
              <Field
                label="游戏可执行文件"
                htmlFor={execPathId}
                layout="inline"
                labelClassName="sm:w-28 whitespace-nowrap"
              >
                <div className="flex items-center gap-1.5">
                  <OpticalInput
                    id={execPathId}
                    type="text"
                    surface="z2"
                    aria-label="游戏可执行文件 (game_exec_path)"
                    value={gameExecPath}
                    onChange={(event) => {
                      setGameExecPath(event.target.value);
                      if (error) setError(null);
                    }}
                    disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="例如 D:\Games\MyGame\Game.exe"
                    wrapperClassName="min-w-0 flex-1"
                    className="font-mono text-xs"
                  />
                  <GabButton
                    size="sm"
                    variant="secondary"
                    iconOnly
                    onClick={() => void handlePickExecPath()}
                    disabled={busy || pickingExec}
                    title={pickingExec ? "选择中…" : "选择文件"}
                    aria-label={pickingExec ? "选择中…" : "选择文件"}
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                </div>
              </Field>
            ) : (
              <Field
                label="模拟器安装目录"
                htmlFor={emuDirId}
                layout="inline"
                labelClassName="sm:w-28 whitespace-nowrap"
              >
                <div className="flex items-center gap-1.5">
                  <OpticalInput
                    id={emuDirId}
                    type="text"
                    surface="z2"
                    aria-label="模拟器安装目录 (emulator_dir)"
                    value={emulatorDir}
                    onChange={(event) => {
                      setEmulatorDir(event.target.value);
                      if (error) setError(null);
                    }}
                    disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="例如 C:\Program Files\BlueStacks_nxt"
                    wrapperClassName="min-w-0 flex-1"
                    className="font-mono text-xs"
                  />
                  <GabButton
                    size="sm"
                    variant="secondary"
                    iconOnly
                    onClick={() => void handlePickEmulatorDir()}
                    disabled={busy || pickingEmuDir}
                    title={pickingEmuDir ? "选择中…" : "选择目录"}
                    aria-label={pickingEmuDir ? "选择中…" : "选择目录"}
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                </div>
              </Field>
            )}

            <Field
              label="关联游戏进程名"
              htmlFor={processNamesId}
              error={probeError}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
            >
              <div className="flex items-center gap-1.5">
                <OpticalInput
                  id={processNamesId}
                  type="text"
                  surface="z2"
                  aria-label="关联游戏进程名 (game_process_names)"
                  value={processNamesText}
                  invalid={Boolean(probeError)}
                  onChange={(event) => setProcessNamesText(event.target.value)}
                  onBlur={handleProcessNamesBlur}
                  disabled={busy}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="例如 Game.exe, GameLauncher.exe"
                  wrapperClassName="min-w-0 flex-1"
                  className="font-mono text-xs"
                />
                <GabButton
                  size="sm"
                  variant="secondary"
                  iconOnly
                  onClick={() => void handleProbeProcesses()}
                  disabled={busy || probingProcesses}
                  title={probingProcesses ? "探测中…" : "探测候选进程"}
                  aria-label={probingProcesses ? "探测中…" : "探测候选进程"}
                >
                  {probingProcesses ? (
                    <RefreshCw
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </GabButton>
              </div>
            </Field>

            {platform === "emulator" ? (
              <>
                <Field
                  label="模拟器实例索引"
                  htmlFor={emuIndexId}
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <OpticalInput
                    id={emuIndexId}
                    type="number"
                    surface="z2"
                    aria-label="模拟器实例索引 (emulator_index)"
                    min={0}
                    step={1}
                    value={emulatorIndexText}
                    onChange={(event) =>
                      setEmulatorIndexText(event.target.value)
                    }
                    onBlur={() =>
                      setEmulatorIndexText(
                        String(parseEmulatorIndex(emulatorIndexText))
                      )
                    }
                    disabled={busy}
                    className="optical-tabular font-mono text-xs"
                  />
                </Field>

                <Field
                  label="ADB 地址"
                  htmlFor={adbAddressId}
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <OpticalInput
                    id={adbAddressId}
                    type="text"
                    surface="z2"
                    aria-label="ADB 地址 (adb_address)"
                    value={adbAddress}
                    onChange={(event) => setAdbAddress(event.target.value)}
                    disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="可选，例如 127.0.0.1:16384"
                    className="font-mono text-xs"
                  />
                </Field>

                <Field
                  label="Android 包名"
                  htmlFor={androidPackageId}
                  error={packageError}
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <div className="flex items-center gap-1.5">
                    <OpticalInput
                      id={androidPackageId}
                      type="text"
                      surface="z2"
                      aria-label="Android 包名 (android_package)"
                      value={androidPackage}
                      invalid={Boolean(packageError)}
                      onChange={(event) =>
                        setAndroidPackage(event.target.value)
                      }
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="例如 com.bilibili.fatego"
                      wrapperClassName="min-w-0 flex-1"
                      className="font-mono text-xs"
                    />
                    <GabButton
                      size="sm"
                      variant="secondary"
                      iconOnly
                      onClick={() => void handleScanPackages()}
                      disabled={busy || scanningPackages}
                      title={scanningPackages ? "扫描中…" : "扫描包名"}
                      aria-label={scanningPackages ? "扫描中…" : "扫描包名"}
                    >
                      {scanningPackages ? (
                        <RefreshCw
                          className="h-3.5 w-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Smartphone
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                      )}
                    </GabButton>
                  </div>
                </Field>

                <Field
                  label="图标 / 快捷方式"
                  htmlFor={execPathId}
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <div className="flex items-center gap-1.5">
                    <OpticalInput
                      id={execPathId}
                      type="text"
                      surface="z2"
                      aria-label="游戏图标 / 备用快捷方式路径 (game_exec_path)"
                      value={gameExecPath}
                      onChange={(event) => {
                        setGameExecPath(event.target.value);
                        if (error) setError(null);
                      }}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="选填，例如 D:\Icons\fgo.ico"
                      wrapperClassName="min-w-0 flex-1"
                      className="font-mono text-xs"
                    />
                    <GabButton
                      size="sm"
                      variant="secondary"
                      iconOnly
                      onClick={() => void handlePickExecPath()}
                      disabled={busy || pickingExec}
                      title={pickingExec ? "选择中…" : "选择文件"}
                      aria-label={pickingExec ? "选择中…" : "选择文件"}
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    </GabButton>
                  </div>
                </Field>
              </>
            ) : null}

            <Field
              label="游戏图标预览"
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
              className="md:col-span-2"
            >
              <div className="flex items-center gap-3">
                <div
                  ref={previewBoxRef}
                  id="modalGameIconPreview"
                  className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-opt-md bg-surface-2"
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
                    size={36}
                    revision={previewRev}
                    overrideUrl={previewUrl}
                    onLoadStatus={setIconLoadStatus}
                  />
                </div>
                <p
                  className={`min-w-0 flex-1 truncate text-xs leading-4 ${iconPreviewHintClass}`}
                >
                  {iconPreviewHint}
                </p>
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={() => {
                    setIconLoadStatus(null);
                    setPreviewRev((prev) => prev + 1);
                  }}
                  disabled={busy}
                  title="刷新图标"
                  aria-label="刷新图标"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                </GabButton>
              </div>
            </Field>
          </InlinePairGrid>

          {probeResult ? (
            <div className="rounded-opt-md bg-surface-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="gab-badge gab-badge-gray gab-badge-sm">
                  检测到 {probeCandidates.length} 个候选宿主机进程 · 点击切换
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
                        className="gab-chip h-7 max-w-full cursor-pointer px-2.5 text-xs font-medium"
                      >
                        <span className="truncate font-mono">
                          {candidate.name}
                        </span>
                        {candidate.label &&
                        candidate.label !== candidate.name ? (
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

          {platform === "emulator" && packageResult ? (
            <div className="rounded-opt-md bg-surface-2 p-3">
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
                        aria-pressed={isSelected || isForeground}
                        title={isForeground ? `${pkg}（当前前台）` : pkg}
                        className="gab-chip h-7 max-w-full cursor-pointer px-2.5 text-xs font-medium"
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
        </SectionGroup>
        </div>

        <div
          ref={(node) => {
            sectionRefs.current.policy = node;
          }}
          data-waterfall-section="policy"
          data-arrived={arrivedSection === "policy" ? "true" : undefined}
          className="gab-waterfall-section scroll-mt-2"
        >
          <PolicySectionBlock
            title="默认启停策略"
            platform={platform}
            fallbackProcessNames={normalizedProcesses}
            disabled={busy}
            policy={processPolicy}
            customConfig={toCustomPolicyConfig(customPolicy)}
            onPolicyChange={(nextPolicy, nextCustomConfig) => {
              immediateSaveRef.current = true;
              setProcessPolicy(nextPolicy);
              setCustomPolicy(
                readCustomPolicyForm(nextCustomConfig, normalizedProcesses)
              );
            }}
            policyAriaLabel="默认启停策略"
          />
        </div>

        <div
          ref={(node) => {
            sectionRefs.current.window = node;
          }}
          data-waterfall-section="window"
          data-arrived={arrivedSection === "window" ? "true" : undefined}
          className="gab-waterfall-section scroll-mt-2"
        >
          <WindowSectionBlock
            title="默认窗口控制"
            platform={platform}
            fallbackProcessNames={normalizedProcesses}
            disabled={busy}
            windowControl={windowControl}
            onWindowControlChange={setWindowControl}
            windowActive={open}
            gameName={name.trim() || initialGame?.name || ""}
            execPath={trimmedExecPath}
            emulatorDir={trimmedEmuDir}
            emulatorIndex={parsedEmuIndex}
          />
        </div>
      </form>
  );

  if (presentation === "inline") {
    if (!inlinePresence.mounted) {
      return null;
    }
    return (
      <div
        data-game-inline-editor="true"
        data-process-detail-scroll-lock={open ? "true" : undefined}
        data-open={inlinePresence.visible ? "true" : "false"}
        data-settled={inlineSettled ? "true" : undefined}
        className="gab-inline-sheet-grid col-start-1 row-start-1 z-20 min-h-0 min-w-0 self-stretch"
      >
        <div className="gab-inline-sheet-inner flex min-h-0 flex-col">
          <section
            role="region"
            aria-label="编辑游戏条目"
            className="flex min-h-0 flex-1 flex-col bg-canvas pt-2"
          >
            <div className="flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:items-stretch md:gap-7">
              <aside className="gab-scroll-thin shrink-0 md:w-44 md:overflow-y-auto md:pb-6 xl:w-48">
                <VerticalAnchorNav
                  items={GAME_SECTIONS}
                  activeId={activeSection}
                  onSelect={handleSelectSection}
                  ariaLabel="游戏配置分区"
                />
              </aside>

              <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <div
                  ref={bodyScrollRef}
                  data-testid="game-editor-scroll-body"
                  className="gab-scroll-thin gab-scroll-stable min-h-0 min-w-0 flex-1 pb-8 md:overflow-y-auto md:pr-2"
                >
                  {formContent}
                </div>
                <ScrollEdgeFade
                  targetRef={bodyScrollRef}
                  topHeight={28}
                  bottomHeight={32}
                />
              </div>
            </div>

            <footer className="mt-3 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-divider pt-3 pb-2">
              {footerContent}
            </footer>
          </section>
        </div>
      </div>
    );
  }

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="lg"
      heightMode="fixed"
      busy={busy}
      eyebrow={isEdit ? "EDIT GAME · 编辑游戏" : "NEW GAME · 新建游戏"}
      title={isEdit ? "编辑游戏条目" : "新建游戏条目"}
      footer={footerContent}
    >
      {formContent}
    </ModalShell>
  );
}

export default GameModal;
