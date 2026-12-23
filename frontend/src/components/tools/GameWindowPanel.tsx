import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Loader2, Save, Search, X } from "lucide-react";
import * as apiClient from "../../api/client.js";
import {
  probeEmulatorWindow,
  probePcLaunch,
  saveGame,
  testEmulatorWindow,
  testPcWindow,
} from "../../api/client.js";
import type {
  GameEntry,
  ProbeEmulatorWindowResponse,
  ProbePcLaunchResponse,
  TestEmulatorWindowResponse,
  TestPcWindowResponse,
  WindowControlConfig,
  WindowInfo,
  WindowMonitorInfo,
} from "../../api/types.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  createDefaultWindowControl,
  EMU_LOCK_WINDOW_OPTIONS,
  EMU_RESOLUTION_PRESETS,
  PC_RESOLUTION_PRESETS,
  POST_LAUNCH_STATE_OPTIONS,
  WINDOW_ENGINE_OPTIONS,
  WINDOW_LAUNCH_ARGS_MODE_OPTIONS,
  WINDOW_MODE_OPTIONS,
  WINDOW_SCOPE_OPTIONS,
  type ToolOption,
} from "./toolsConstants.js";

export interface GameWindowPanelProps {
  game: GameEntry;
  open: boolean;
  onClose?: () => void;
}

type ProbeResult =
  | { kind: "pc"; data: ProbePcLaunchResponse }
  | { kind: "emulator"; data: ProbeEmulatorWindowResponse };

type TestResult =
  | { kind: "pc"; data: TestPcWindowResponse }
  | { kind: "emulator"; data: TestEmulatorWindowResponse };

type BusyAction = "probe" | "test" | "save" | null;

type WindowGeometryLike = Partial<WindowInfo> & {
  left?: number;
  top?: number;
  client_width?: number;
  client_height?: number;
};

async function fetchWindowMonitorsSafe(): Promise<WindowMonitorInfo[]> {
  try {
    const mutable = apiClient as unknown as Record<string, unknown>;
    const fn = mutable.getWindowMonitors;
    if (typeof fn !== "function") return [];
    const res = await (fn as unknown as () => Promise<{ monitors?: WindowMonitorInfo[] }>)();
    return Array.isArray(res?.monitors) ? res.monitors : [];
  } catch {
    // Isolated tests may mock api/client with a partial object.
    return [];
  }
}

function buildMonitorSelectOptions(
  monitors: readonly WindowMonitorInfo[],
  selectedIndex: number
): OpticalSelectOption<string>[] {
  const options: OpticalSelectOption<string>[] = [];
  const seen = new Set<string>();
  for (const monitor of monitors) {
    const idx = Number.isFinite(monitor.index)
      ? Math.max(0, Math.trunc(monitor.index))
      : 0;
    const key = String(idx);
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = monitor.is_primary || idx === 0 ? "主显示器" : `显示器 ${idx}`;
    const label =
      monitor.width > 0 && monitor.height > 0
        ? `${prefix} (${monitor.width}x${monitor.height})`
        : prefix;
    options.push({ value: key, label });
  }
  if (!seen.has("0")) {
    options.unshift({ value: "0", label: "主显示器 (跟随系统默认)" });
  }
  const selected = String(Math.max(0, Math.trunc(selectedIndex || 0)));
  if (!seen.has(selected) && selected !== "0") {
    options.push({ value: selected, label: `显示器 ${selected}` });
  }
  return options;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatWindowGeometry(win: Partial<WindowInfo> | undefined): string {
  if (!win) return "";
  const geo = win as WindowGeometryLike;
  const parts: string[] = [];
  const winW = finiteNumberOrNull(geo.window_w);
  const winH = finiteNumberOrNull(geo.window_h);
  if (winW !== null && winH !== null) parts.push(`外框 ${winW}×${winH}`);
  const left = finiteNumberOrNull(geo.window_x) ?? finiteNumberOrNull(geo.left);
  const top = finiteNumberOrNull(geo.window_y) ?? finiteNumberOrNull(geo.top);
  if (left !== null && top !== null) parts.push(`坐标 (${left}, ${top})`);
  const clientW = finiteNumberOrNull(geo.client_w) ?? finiteNumberOrNull(geo.client_width);
  const clientH = finiteNumberOrNull(geo.client_h) ?? finiteNumberOrNull(geo.client_height);
  if (clientW !== null && clientH !== null) {
    parts.push(`客户区 ${clientW}×${clientH}`);
  }
  return parts.join(" · ");
}

function toSelectOptions<T extends string>(
  options: readonly ToolOption<T>[]
): OpticalSelectOption<T>[] {
  return options.map((option) => ({ value: option.value, label: option.label }));
}

const WINDOW_SCOPE_SELECT_OPTIONS = toSelectOptions(WINDOW_SCOPE_OPTIONS);
const WINDOW_MODE_SELECT_OPTIONS = toSelectOptions(WINDOW_MODE_OPTIONS);
const POST_LAUNCH_STATE_SELECT_OPTIONS = toSelectOptions(POST_LAUNCH_STATE_OPTIONS);
const WINDOW_ENGINE_SELECT_OPTIONS = toSelectOptions(WINDOW_ENGINE_OPTIONS);
const WINDOW_LAUNCH_ARGS_SELECT_OPTIONS = toSelectOptions(
  WINDOW_LAUNCH_ARGS_MODE_OPTIONS
);
const EMU_LOCK_WINDOW_SELECT_OPTIONS = toSelectOptions(EMU_LOCK_WINDOW_OPTIONS);

const INPUT_CLASS =
  "h-8 w-full rounded-lg bg-surface-3 px-2.5 text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
const INPUT_NUM_CLASS = `${INPUT_CLASS} optical-tabular font-mono`;
const INPUT_MONO_CLASS = `${INPUT_CLASS} font-mono`;

const ACTION_BTN_CLASS =
  "optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

function buildWindowControlDraft(game: GameEntry): WindowControlConfig {
  return {
    ...createDefaultWindowControl(),
    ...(game.window_control ?? {}),
  };
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function parseNonNegativeInt(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parseNullableInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parsePcResolutionPreset(value: string): { width: number; height: number } {
  const [rawWidth, rawHeight] = value.split("x");
  return {
    width: parseNonNegativeInt(rawWidth ?? "0"),
    height: parseNonNegativeInt(rawHeight ?? "0"),
  };
}

function parseEmuResolutionPreset(value: string): {
  width: number;
  height: number;
  dpi: number;
} {
  const [rawSize, rawDpi] = value.split("@");
  const [rawWidth, rawHeight] = (rawSize ?? "0x0").split("x");
  return {
    width: parseNonNegativeInt(rawWidth ?? "0"),
    height: parseNonNegativeInt(rawHeight ?? "0"),
    dpi: parseNonNegativeInt(rawDpi ?? "0"),
  };
}

function PanelSection({
  first = false,
  children,
}: {
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={first ? "" : "mt-4 border-t border-divider/60 pt-3"}>
      {children}
    </div>
  );
}

function FieldLabel({ children }: { children: ReactNode }) {
  return <span className="gab-eyebrow block">{children}</span>;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <span className="text-xs font-medium text-ink-primary">{label}</span>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">{description}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

function PresetChip({
  active,
  label,
  title,
  disabled = false,
  onClick,
}: {
  active: boolean;
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
        active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
      }`}
    >
      {label}
    </button>
  );
}

function formatFlagLabel(supported: boolean): string {
  return supported ? "支持" : "不支持";
}

function buildPcProbeLines(data: ProbePcLaunchResponse): string[] {
  if (data.success === false) {
    return [`自查失败：${data.error || "未能完成探测"}`];
  }
  const lines: string[] = [];
  const fp = data.fingerprint;
  if (fp) {
    lines.push(`引擎：${fp.engine_label} (${fp.engine})`);
    if (fp.target_exe) lines.push(`目标：${fp.target_exe}`);
    if (fp.working_dir) lines.push(`工作目录：${fp.working_dir}`);
    if (fp.is_shortcut) {
      lines.push(`快捷方式参数：${fp.shortcut_args || "(无)"}`);
    }
    if (fp.has_launcher_risk) lines.push("风险：检测到启动器/壳进程接管风险");
    const evidence = fp.evidence ?? [];
    if (evidence.length > 0) {
      lines.push(`依据：${evidence.join(", ")}`);
    } else {
      lines.push("依据：未命中引擎目录特征");
    }
    const warnings = fp.warnings ?? [];
    if (warnings.length > 0) lines.push(`警告：${warnings.join("；")}`);
    const suggestions = fp.suggestions ?? [];
    if (suggestions.length > 0) lines.push(`建议：${suggestions.join("；")}`);
  }
  const live = data.live_processes ?? [];
  if (live.length > 0) {
    const summary = live
      .map((proc) => {
        const args = proc.safe_args.length > 0 ? proc.safe_args.join(" ") : "(无安全参数)";
        const redacted = proc.has_redacted ? " [含脱敏参数]" : "";
        return `${proc.name}(PID ${proc.pid}) ${args}${redacted}`;
      })
      .join(" | ");
    lines.push(`实时进程：${summary}`);
  }
  if (lines.length === 0) {
    lines.push("未探测到引擎指纹或运行中的游戏进程。");
  }
  return lines;
}

function buildEmulatorProbeLines(data: ProbeEmulatorWindowResponse): string[] {
  if (data.success === false) {
    return [`探测失败：${data.error || "未能完成探测"}`];
  }
  const lines: string[] = [];
  const cap = data.capabilities;
  if (cap) {
    if (cap.detected) {
      lines.push(
        `控制台：${cap.driver_label} (${cap.driver_name}) · ${
          cap.console_exe || "未定位 console.exe"
        } · ${cap.console_verified ? "已验证" : "未验证"}`
      );
      lines.push(
        `能力：改分辨率 ${formatFlagLabel(cap.supports_android_resolution)} · 读分辨率 ${formatFlagLabel(
          cap.supports_read_resolution
        )} · 锁定窗口 ${formatFlagLabel(cap.supports_lock_window)} · 宿主 Win32 ${formatFlagLabel(
          cap.supports_host_win32
        )}`
      );
    } else {
      lines.push(`控制台：未检测到受支持的模拟器控制台 (${cap.driver_label})`);
    }
    if (cap.warnings.length > 0) lines.push(`警告：${cap.warnings.join("；")}`);
  }
  const inst = data.instance;
  if (inst) {
    const geometry = formatWindowGeometry(inst.window);
    const hostSize = geometry ? ` · ${geometry}` : "";
    lines.push(
      `实例：#${inst.index} ${inst.instance_name || "(未命名)"} · ${
        inst.is_running ? `运行中(PID ${inst.pid})` : "未运行"
      } · 当前 Android ${inst.android_width}×${inst.android_height} @ ${inst.android_dpi} DPI${hostSize}`
    );
  }
  if (lines.length === 0) {
    lines.push("未探测到模拟器控制台能力或实例信息。");
  }
  return lines;
}

function buildPcTestLines(data: TestPcWindowResponse): string[] {
  if (data.success === false) {
    return [`测试失败：${data.error || "未能完成测试"}`];
  }
  const lines: string[] = [];
  if (data.message) lines.push(data.message);
  if (data.reason) lines.push(`原因：${data.reason}`);
  if (typeof data.found === "boolean") {
    lines.push(data.found ? "已定位窗口" : "未定位到窗口");
  }
  if (typeof data.client_w === "number" && typeof data.client_h === "number") {
    lines.push(`客户区 ${data.client_w}×${data.client_h}`);
  }
  if (typeof data.borderless === "boolean") {
    lines.push(data.borderless ? "无边框状态：是" : "无边框状态：否");
  }
  if (typeof data.degraded === "boolean" && data.degraded) {
    lines.push("已降级处理");
  }
  if (lines.length === 0) lines.push("已完成窗口定位测试。");
  return lines;
}

function buildEmulatorTestLines(data: TestEmulatorWindowResponse): string[] {
  if (data.success === false) {
    return [`测试失败：${data.error || "未能完成测试"}`];
  }
  const lines: string[] = [];
  if (data.message) lines.push(data.message);
  if (data.prelaunch?.reason) lines.push(`预启动：${data.prelaunch.reason}`);
  if (typeof data.found === "boolean") {
    lines.push(data.found ? "已定位窗口" : "未定位到窗口");
  }
  const geometry = formatWindowGeometry(data.window ?? data.instance?.window);
  if (geometry) lines.push(`宿主窗口：${geometry}`);
  if (typeof data.degraded === "boolean" && data.degraded) {
    lines.push("已降级处理");
  }
  if (lines.length === 0) lines.push("已完成模拟器窗口测试。");
  return lines;
}

/**
 * Collapsible PC & Emulator window control and resolution calibration panel.
 * Borderless Z1 surface (`bg-surface-1`) hosting Z2 readouts and Z3 input wells.
 */
export function GameWindowPanel({ game, open, onClose }: GameWindowPanelProps) {
  const toast = useGabToast();
  const { refreshState } = useGabStore();

  const [draft, setDraft] = useState<WindowControlConfig>(() =>
    buildWindowControlDraft(game)
  );
  const [isDirty, setIsDirty] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [monitors, setMonitors] = useState<WindowMonitorInfo[]>([]);

  const platform = game.platform ?? "emulator";
  const isPc = platform === "pc";
  const processNamesCsv = useMemo(
    () => (game.game_process_names ?? []).join(","),
    [game.game_process_names]
  );

  const windowControlKey = useMemo(
    () => JSON.stringify(game.window_control ?? null),
    [game.window_control]
  );
  const lastSyncRef = useRef<{ id: string; key: string }>({
    id: game.id,
    key: windowControlKey,
  });

  // Reset when switching games, or when the server-side window_control changes while clean.
  useEffect(() => {
    const prev = lastSyncRef.current;
    const idChanged = prev.id !== game.id;
    if (idChanged) {
      lastSyncRef.current = { id: game.id, key: windowControlKey };
      setDraft(buildWindowControlDraft(game));
      setIsDirty(false);
      setProbeResult(null);
      setTestResult(null);
      return;
    }
    if (prev.key !== windowControlKey && !isDirty) {
      lastSyncRef.current = { id: game.id, key: windowControlKey };
      setDraft(buildWindowControlDraft(game));
    }
  }, [game, windowControlKey, isDirty]);

  // Load real monitor topology whenever the panel opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchWindowMonitorsSafe().then((list) => {
      if (!cancelled) setMonitors(list);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const patchDraft = useCallback((patch: Partial<WindowControlConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setIsDirty(true);
  }, []);

  const handleProbe = useCallback(async () => {
    if (busyAction !== null) return;
    setBusyAction("probe");
    try {
      if (isPc) {
        const res = await probePcLaunch({
          exec_path: game.game_exec_path ?? "",
          process_names: processNamesCsv || undefined,
        });
        setProbeResult({ kind: "pc", data: res });
        if (res.success === false) {
          toast({
            type: "error",
            title: "启动参数自查失败",
            description: res.error || "未能完成探测",
          });
        }
      } else {
        const res = await probeEmulatorWindow({
          emu_dir: game.emulator_dir ?? "",
          index: game.emulator_index ?? 0,
          process_names: processNamesCsv || undefined,
        });
        setProbeResult({ kind: "emulator", data: res });
        if (res.success === false) {
          toast({
            type: "error",
            title: "探测模拟器能力失败",
            description: res.error || "未能完成探测",
          });
        }
      }
    } catch (error) {
      toast({
        type: "error",
        title: isPc ? "启动参数自查失败" : "探测模拟器能力失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, game, isPc, processNamesCsv, toast]);

  const handleTest = useCallback(async () => {
    if (busyAction !== null) return;
    setBusyAction("test");
    try {
      if (isPc) {
        const res = await testPcWindow({
          name: game.name,
          game_exec_path: game.game_exec_path ?? "",
          game_process_names: game.game_process_names ?? [],
          window_control: draft,
        });
        setTestResult({ kind: "pc", data: res });
        if (res.success === false) {
          toast({
            type: "error",
            title: "测试窗口定位失败",
            description: res.error || res.reason || "未能定位窗口",
          });
        } else {
          const parts: string[] = [];
          if (res.message) parts.push(res.message);
          if (res.reason) parts.push(res.reason);
          if (typeof res.found === "boolean") {
            parts.push(res.found ? "已定位窗口" : "未定位到窗口");
          }
          if (typeof res.client_w === "number" && typeof res.client_h === "number") {
            parts.push(`客户区 ${res.client_w}×${res.client_h}`);
          }
          if (typeof res.degraded === "boolean" && res.degraded) {
            parts.push("已降级处理");
          }
          toast({
            type: res.degraded || res.found === false ? "warning" : "success",
            title: "窗口定位测试完成",
            description: parts.join(" · ") || "已完成窗口定位测试",
          });
        }
      } else {
        const res = await testEmulatorWindow({
          name: game.name,
          emulator_dir: game.emulator_dir ?? "",
          emulator_index: game.emulator_index ?? 0,
          game_process_names: game.game_process_names ?? [],
          window_control: draft,
        });
        setTestResult({ kind: "emulator", data: res });
        if (res.success === false) {
          toast({
            type: "error",
            title: "测试启动与定位失败",
            description: res.error || res.message || "未能完成测试",
          });
        } else {
          const parts: string[] = [];
          if (res.message) parts.push(res.message);
          if (typeof res.found === "boolean") {
            parts.push(res.found ? "已定位窗口" : "未定位到窗口");
          }
          if (res.prelaunch?.reason) parts.push(res.prelaunch.reason);
          if (typeof res.degraded === "boolean" && res.degraded) {
            parts.push("已降级处理");
          }
          toast({
            type: res.degraded || res.found === false ? "warning" : "success",
            title: "模拟器启动与定位测试完成",
            description: parts.join(" · ") || "已完成测试",
          });
        }
      }
    } catch (error) {
      toast({
        type: "error",
        title: isPc ? "测试窗口定位失败" : "测试启动与定位失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, draft, game, isPc, toast]);

  const handleSave = useCallback(async () => {
    if (busyAction !== null) return;
    setBusyAction("save");
    try {
      const res = await saveGame({ ...game, window_control: draft });
      if (res.success === false) {
        toast({
          type: "error",
          title: "保存窗口配置失败",
          description: "服务端未确认保存结果",
        });
        return;
      }
      await refreshState();
      setIsDirty(false);
      toast({
        type: "success",
        title: "窗口配置已保存",
        description: `已更新「${game.name || "未命名游戏"}」的窗口控制设置`,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "保存窗口配置失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, draft, game, refreshState, toast]);

  const busy = busyAction !== null;
  const probing = busyAction === "probe";
  const testing = busyAction === "test";
  const saving = busyAction === "save";

  const probeLines = useMemo(() => {
    if (!probeResult) return [];
    return probeResult.kind === "pc"
      ? buildPcProbeLines(probeResult.data)
      : buildEmulatorProbeLines(probeResult.data);
  }, [probeResult]);

  const testLines = useMemo(() => {
    if (!testResult) return [];
    return testResult.kind === "pc"
      ? buildPcTestLines(testResult.data)
      : buildEmulatorTestLines(testResult.data);
  }, [testResult]);

  const monitorSelectOptions = useMemo(
    () => buildMonitorSelectOptions(monitors, draft.target_monitor),
    [monitors, draft.target_monitor]
  );

  const probeFailed = probeResult ? probeResult.data.success === false : false;
  const testFailed = testResult ? testResult.data.success === false : false;

  const pcProbeFingerprint =
    probeResult?.kind === "pc" && probeResult.data.success !== false
      ? probeResult.data.fingerprint
      : undefined;
  const pcSafeLive =
    probeResult?.kind === "pc" && probeResult.data.success !== false
      ? (probeResult.data.live_processes ?? []).find(
          (proc) => proc.has_safe_args && proc.safe_args.length > 0
        )
      : undefined;
  const pcProbeEngine = pcProbeFingerprint?.engine ?? "";
  const showPcEnginePresets =
    pcProbeEngine === "unity" || pcProbeEngine === "unreal";

  return (
    <OpticalCollapse open={open} allowOverflowWhenSettled>
      <div className="pt-3">
        <section className="rounded-2xl bg-surface-1 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink-primary">
                  窗口控制与分辨率校准
                </h3>
                <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                  {isPc ? "PC 引擎/Win32" : "模拟器分辨率/宿主校准"}
                </span>
                {isDirty ? (
                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] text-status-warning">
                    有未保存修改
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                {isPc
                  ? "配置 PC 客户端启动参数注入、窗口模式与 Win32 客户区校准；修改后点击保存生效。"
                  : "配置模拟器冷启动前 Android 分辨率/DPI 同步与宿主窗口定位校准；修改后点击保存生效。"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void handleProbe();
                }}
                disabled={busy}
                className={ACTION_BTN_CLASS}
              >
                {probing ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="h-3 w-3" aria-hidden="true" />
                )}
                {isPc ? "自查启动参数" : "探测模拟器能力"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleTest();
                }}
                disabled={busy}
                className={ACTION_BTN_CLASS}
              >
                {testing ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-3 w-3" aria-hidden="true" />
                )}
                {isPc ? "测试窗口定位" : "测试启动与定位"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleSave();
                }}
                disabled={busy}
                className="optical-btn-primary inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-3 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-3 w-3" aria-hidden="true" />
                )}
                {saving ? "保存中…" : "保存窗口配置"}
              </button>
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭窗口控制面板"
                  title="关闭"
                  className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          <OpticalCollapse open={Boolean(probeResult)} allowOverflowWhenSettled>
            <div className="pt-3">
              {probeResult ? (
            <div className="rounded-xl bg-surface-2 p-3 font-mono text-xs text-ink-secondary">
              <div className="flex items-start justify-between gap-2">
                <div
                  className={`min-w-0 flex-1 space-y-1 break-all ${
                    probeFailed ? "text-status-warning" : ""
                  }`}
                >
                  {probeLines.map((line, index) => (
                    <p key={`${index}-${line}`} className="leading-5">
                      {line}
                    </p>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setProbeResult(null)}
                  aria-label="关闭探测结果"
                  title="关闭探测结果"
                  className="optical-btn-ghost inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
              {probeResult.kind === "pc" && !probeFailed && (pcSafeLive || showPcEnginePresets) ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-divider/60 pt-2 font-sans">
                  {pcSafeLive ? (
                    <button
                      type="button"
                      onClick={() => {
                        patchDraft({
                          custom_launch_args: pcSafeLive.safe_args.join(" "),
                        });
                        toast({
                          type: "success",
                          title: "已填入安全窗口参数",
                          description: pcSafeLive.name,
                        });
                      }}
                      disabled={busy}
                      className={ACTION_BTN_CLASS}
                    >
                      填入安全窗口参数
                    </button>
                  ) : null}
                  {showPcEnginePresets ? (
                    <>
                      <button
                        type="button"
                        title="套用推荐预设"
                        aria-label="套用推荐预设：套用 1280×720 无边框"
                        onClick={() => {
                          patchDraft({
                            window_mode: "borderless",
                            target_width: 1280,
                            target_height: 720,
                          });
                          toast({
                            type: "success",
                            title: "已套用推荐预设",
                            description: "1280×720 无边框",
                          });
                        }}
                        disabled={busy}
                        className={ACTION_BTN_CLASS}
                      >
                        套用 1280×720 无边框
                      </button>
                      <button
                        type="button"
                        title="套用推荐预设"
                        aria-label="套用推荐预设：套用 1920×1080 无边框"
                        onClick={() => {
                          patchDraft({
                            window_mode: "borderless",
                            target_width: 1920,
                            target_height: 1080,
                          });
                          toast({
                            type: "success",
                            title: "已套用推荐预设",
                            description: "1920×1080 无边框",
                          });
                        }}
                        disabled={busy}
                        className={ACTION_BTN_CLASS}
                      >
                        套用 1920×1080 无边框
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
              ) : null}
            </div>
          </OpticalCollapse>

          <OpticalCollapse open={Boolean(testResult)} allowOverflowWhenSettled>
            <div className="pt-3">
              {testResult ? (
            <div className="rounded-xl bg-surface-2 p-3 font-mono text-xs text-ink-secondary">
              <div className="flex items-start justify-between gap-2">
                <div
                  className={`min-w-0 flex-1 space-y-1 break-all ${
                    testFailed ? "text-status-warning" : ""
                  }`}
                >
                  {testLines.map((line, index) => (
                    <p key={`${index}-${line}`} className="leading-5">
                      {line}
                    </p>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setTestResult(null)}
                  aria-label="关闭测试结果"
                  title="关闭测试结果"
                  className="optical-btn-ghost inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </div>
              ) : null}
            </div>
          </OpticalCollapse>

          <PanelSection first>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel>生效范围 (apply_scope)</FieldLabel>
                <OpticalSelect<WindowControlConfig["apply_scope"]>
                  options={WINDOW_SCOPE_SELECT_OPTIONS}
                  value={draft.apply_scope}
                  onChange={(value) => patchDraft({ apply_scope: value })}
                  ariaLabel="窗口控制生效范围"
                  disabled={busy}
                  size="md"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
              </div>
              {!isPc ? (
                <div>
                  <FieldLabel>目标显示器 (target_monitor)</FieldLabel>
                  <OpticalSelect<string>
                    options={monitorSelectOptions}
                    value={String(draft.target_monitor)}
                    onChange={(value) =>
                      patchDraft({ target_monitor: parseNonNegativeInt(value) })
                    }
                    ariaLabel="目标显示器 (target_monitor)"
                    disabled={busy}
                    size="md"
                    className="mt-1.5 w-full"
                    triggerClassName="w-full"
                  />
                </div>
              ) : null}
            </div>
          </PanelSection>

          {isPc ? (
            <>
              <PanelSection>
                <FieldLabel>目标分辨率预设</FieldLabel>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {PC_RESOLUTION_PRESETS.map((preset) => {
                    const active = `${draft.target_width}x${draft.target_height}` === preset.value;
                    return (
                      <PresetChip
                        key={preset.value}
                        active={active}
                        label={preset.label}
                        title={preset.description}
                        disabled={busy}
                        onClick={() => {
                          const { width, height } = parsePcResolutionPreset(preset.value);
                          patchDraft({
                            target_width: width,
                            target_height: height,
                            ...(width > 0 && draft.window_mode === "keep"
                              ? { window_mode: "borderless" as const }
                              : {}),
                          });
                        }}
                      />
                    );
                  })}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <div>
                    <FieldLabel>目标宽度 (target_width)</FieldLabel>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={draft.target_width}
                      disabled={busy}
                      onChange={(event) =>
                        patchDraft({
                          target_width: parseNonNegativeInt(event.target.value),
                        })
                      }
                      aria-label="目标宽度"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>目标高度 (target_height)</FieldLabel>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={draft.target_height}
                      disabled={busy}
                      onChange={(event) =>
                        patchDraft({
                          target_height: parseNonNegativeInt(event.target.value),
                        })
                      }
                      aria-label="目标高度"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>目标显示器 (target_monitor)</FieldLabel>
                    <OpticalSelect<string>
                      options={monitorSelectOptions}
                      value={String(draft.target_monitor)}
                      onChange={(value) =>
                        patchDraft({ target_monitor: parseNonNegativeInt(value) })
                      }
                      ariaLabel="目标显示器 (target_monitor)"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                </div>
              </PanelSection>

              <PanelSection>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <FieldLabel>窗口模式 (window_mode)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["window_mode"]>
                      options={WINDOW_MODE_SELECT_OPTIONS}
                      value={draft.window_mode}
                      onChange={(value) => patchDraft({ window_mode: value })}
                      ariaLabel="窗口模式"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                  <div>
                    <FieldLabel>启动后窗口状态 (post_launch_state)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["post_launch_state"]>
                      options={POST_LAUNCH_STATE_SELECT_OPTIONS}
                      value={draft.post_launch_state}
                      onChange={(value) => patchDraft({ post_launch_state: value })}
                      ariaLabel="启动后窗口状态"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                  <div>
                    <FieldLabel>引擎识别提示 (engine_hint)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["engine_hint"]>
                      options={WINDOW_ENGINE_SELECT_OPTIONS}
                      value={draft.engine_hint}
                      onChange={(value) =>
                        patchDraft({
                          engine_hint: value,
                          ...(value !== "auto" &&
                          value !== "custom" &&
                          draft.window_mode === "keep"
                            ? { window_mode: "borderless" as const }
                            : {}),
                        })
                      }
                      ariaLabel="引擎识别提示"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                  <div>
                    <FieldLabel>启动参数模式 (launch_args_mode)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["launch_args_mode"]>
                      options={WINDOW_LAUNCH_ARGS_SELECT_OPTIONS}
                      value={draft.launch_args_mode}
                      onChange={(value) => patchDraft({ launch_args_mode: value })}
                      ariaLabel="启动参数模式"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                </div>

                <div className="mt-3">
                  <FieldLabel>
                    附加 / 自定义 CLI 参数 (custom_launch_args)
                  </FieldLabel>
                  <input
                    type="text"
                    value={draft.custom_launch_args}
                    disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="例如 -popupwindow -nolog"
                    onChange={(event) =>
                      patchDraft({ custom_launch_args: event.target.value })
                    }
                    aria-label="自定义启动参数"
                    className={`${INPUT_MONO_CLASS} mt-1.5`}
                  />
                </div>
              </PanelSection>

              <PanelSection>
                <ToggleRow
                  label="强制 Win32 窗口校准 (win32_enforce)"
                  description="窗口定位结果偏离目标时，通过 Win32 API 强制移动、缩放并校准客户区。"
                  checked={draft.win32_enforce}
                  disabled={busy}
                  onChange={(next) => patchDraft({ win32_enforce: next })}
                />
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <FieldLabel>窗口 X 坐标 (pos_x，留空自动)</FieldLabel>
                    <input
                      type="number"
                      step={1}
                      inputMode="numeric"
                      value={draft.pos_x ?? ""}
                      disabled={busy || !draft.win32_enforce}
                      placeholder="自动"
                      onChange={(event) =>
                        patchDraft({ pos_x: parseNullableInt(event.target.value) })
                      }
                      aria-label="窗口 X 坐标"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>窗口 Y 坐标 (pos_y，留空自动)</FieldLabel>
                    <input
                      type="number"
                      step={1}
                      inputMode="numeric"
                      value={draft.pos_y ?? ""}
                      disabled={busy || !draft.win32_enforce}
                      placeholder="自动"
                      onChange={(event) =>
                        patchDraft({ pos_y: parseNullableInt(event.target.value) })
                      }
                      aria-label="窗口 Y 坐标"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                </div>
              </PanelSection>
            </>
          ) : (
            <>
              <PanelSection>
                <ToggleRow
                  label="冷启动前同步 Android 分辨率与 DPI"
                  description="在模拟器冷启动前同步修改实例内部 Android 分辨率与 DPI（emu_sync_resolution）。"
                  checked={draft.emu_sync_resolution}
                  disabled={busy}
                  onChange={(next) => patchDraft({ emu_sync_resolution: next })}
                />
                <div className="mt-3">
                  <FieldLabel>模拟器分辨率 / DPI 预设</FieldLabel>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {EMU_RESOLUTION_PRESETS.map((preset) => {
                      const active =
                        `${draft.emu_android_width}x${draft.emu_android_height}@${draft.emu_android_dpi}` ===
                        preset.value;
                      return (
                        <PresetChip
                          key={preset.value}
                          active={active}
                          label={preset.label}
                          title={preset.description}
                          disabled={busy || !draft.emu_sync_resolution}
                          onClick={() => {
                            const { width, height, dpi } = parseEmuResolutionPreset(
                              preset.value
                            );
                            patchDraft({
                              emu_android_width: width,
                              emu_android_height: height,
                              emu_android_dpi: dpi,
                            });
                          }}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <div>
                      <FieldLabel>Android 宽度 (emu_android_width)</FieldLabel>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        value={draft.emu_android_width}
                        disabled={busy || !draft.emu_sync_resolution}
                        onChange={(event) =>
                          patchDraft({
                            emu_android_width: parseNonNegativeInt(event.target.value),
                          })
                        }
                        aria-label="Android 宽度"
                        className={`${INPUT_NUM_CLASS} mt-1.5`}
                      />
                    </div>
                    <div>
                      <FieldLabel>Android 高度 (emu_android_height)</FieldLabel>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        value={draft.emu_android_height}
                        disabled={busy || !draft.emu_sync_resolution}
                        onChange={(event) =>
                          patchDraft({
                            emu_android_height: parseNonNegativeInt(event.target.value),
                          })
                        }
                        aria-label="Android 高度"
                        className={`${INPUT_NUM_CLASS} mt-1.5`}
                      />
                    </div>
                    <div>
                      <FieldLabel>Android DPI (emu_android_dpi)</FieldLabel>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        value={draft.emu_android_dpi}
                        disabled={busy || !draft.emu_sync_resolution}
                        onChange={(event) =>
                          patchDraft({
                            emu_android_dpi: parseNonNegativeInt(event.target.value),
                          })
                        }
                        aria-label="Android DPI"
                        className={`${INPUT_NUM_CLASS} mt-1.5`}
                      />
                    </div>
                  </div>
                </div>
              </PanelSection>

              <PanelSection>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <FieldLabel>宿主窗口锁定模式 (emu_lock_window)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["emu_lock_window"]>
                      options={EMU_LOCK_WINDOW_SELECT_OPTIONS}
                      value={draft.emu_lock_window}
                      onChange={(value) => patchDraft({ emu_lock_window: value })}
                      ariaLabel="模拟器宿主窗口锁定模式"
                      disabled={busy || !draft.emu_sync_resolution}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                  <div>
                    <FieldLabel>启动后窗口状态 (post_launch_state)</FieldLabel>
                    <OpticalSelect<WindowControlConfig["post_launch_state"]>
                      options={POST_LAUNCH_STATE_SELECT_OPTIONS}
                      value={draft.post_launch_state}
                      onChange={(value) => patchDraft({ post_launch_state: value })}
                      ariaLabel="启动后窗口状态"
                      disabled={busy}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                </div>
              </PanelSection>

              <PanelSection>
                <ToggleRow
                  label="宿主窗口 Win32 校准 (win32_enforce)"
                  description="对模拟器宿主窗口执行 Win32 定位、尺寸与客户区校准。"
                  checked={draft.win32_enforce}
                  disabled={busy}
                  onChange={(next) => patchDraft({ win32_enforce: next })}
                />
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <FieldLabel>宿主窗口宽度 (target_width)</FieldLabel>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={draft.target_width}
                      disabled={busy || !draft.win32_enforce}
                      onChange={(event) =>
                        patchDraft({
                          target_width: parseNonNegativeInt(event.target.value),
                        })
                      }
                      aria-label="宿主窗口宽度"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>宿主窗口高度 (target_height)</FieldLabel>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={draft.target_height}
                      disabled={busy || !draft.win32_enforce}
                      onChange={(event) =>
                        patchDraft({
                          target_height: parseNonNegativeInt(event.target.value),
                        })
                      }
                      aria-label="宿主窗口高度"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>窗口 X 坐标 (pos_x，留空自动)</FieldLabel>
                    <input
                      type="number"
                      step={1}
                      inputMode="numeric"
                      value={draft.pos_x ?? ""}
                      disabled={busy || !draft.win32_enforce}
                      placeholder="自动"
                      onChange={(event) =>
                        patchDraft({ pos_x: parseNullableInt(event.target.value) })
                      }
                      aria-label="窗口 X 坐标"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                  <div>
                    <FieldLabel>窗口 Y 坐标 (pos_y，留空自动)</FieldLabel>
                    <input
                      type="number"
                      step={1}
                      inputMode="numeric"
                      value={draft.pos_y ?? ""}
                      disabled={busy || !draft.win32_enforce}
                      placeholder="自动"
                      onChange={(event) =>
                        patchDraft({ pos_y: parseNullableInt(event.target.value) })
                      }
                      aria-label="窗口 Y 坐标"
                      className={`${INPUT_NUM_CLASS} mt-1.5`}
                    />
                  </div>
                </div>
              </PanelSection>
            </>
          )}
        </section>
      </div>
    </OpticalCollapse>
  );
}
