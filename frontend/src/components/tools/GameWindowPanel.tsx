import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { Check, Loader2, Search, X } from "lucide-react";
import * as apiClient from "../../api/client.js";
import {
  probeEmulatorWindow,
  probePcLaunch,
  testEmulatorWindow,
  testPcWindow,
} from "../../api/client.js";
import type {
  GamePlatform,
  ProbeEmulatorWindowResponse,
  ProbePcLaunchResponse,
  TestEmulatorWindowResponse,
  TestPcWindowResponse,
  WindowControlConfig,
  WindowInfo,
  WindowMonitorInfo,
} from "../../api/types.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useToast } from "../overlay/index.js";
import { describeError, Field, SwitchRow } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabTabs, OpticalInput, type GabTabItem } from "../ui/index.js";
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
  /** Controlled window control value owned by parent draft (`GameModal` or `ProcessDetailView`). */
  value: WindowControlConfig;
  /** Live platform (`pc` vs `emulator`) from the parent draft. */
  platform: GamePlatform;
  /** Parent draft context used only by read-only probe/test endpoints. */
  gameName?: string;
  execPath?: string;
  emulatorDir?: string;
  emulatorIndex?: number;
  processNames?: readonly string[];
  disabled?: boolean;
  /** When false, skips loading monitor list until expanded/visible. Defaults to true. */
  active?: boolean;
  /**
   * Input surface elevation: `z2` (default) for ProcessDetailView on surface-1 panels,
   * `z3` when embedded inside `GameModal`'s `bg-surface-2` modal surface.
   */
  surface?: "z2" | "z3";
  onChange: (next: WindowControlConfig) => void;
}

type ProbeResult =
  | { kind: "pc"; data: ProbePcLaunchResponse }
  | { kind: "emulator"; data: ProbeEmulatorWindowResponse };

type TestResult =
  | { kind: "pc"; data: TestPcWindowResponse }
  | { kind: "emulator"; data: TestEmulatorWindowResponse };

type BusyAction = "probe" | "test" | null;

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
    const res = await (
      fn as unknown as () => Promise<{ monitors?: WindowMonitorInfo[] }>
    )();
    return Array.isArray(res?.monitors) ? res.monitors : [];
  } catch {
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
  const clientW =
    finiteNumberOrNull(geo.client_w) ?? finiteNumberOrNull(geo.client_width);
  const clientH =
    finiteNumberOrNull(geo.client_h) ?? finiteNumberOrNull(geo.client_height);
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

function toTabItems<T extends string>(
  options: readonly ToolOption<T>[]
): readonly GabTabItem[] {
  return options.map((option) => ({ id: option.value, label: option.label }));
}

const WINDOW_SCOPE_SELECT_OPTIONS = toSelectOptions(WINDOW_SCOPE_OPTIONS);
const WINDOW_MODE_TAB_ITEMS = toTabItems(WINDOW_MODE_OPTIONS);
const POST_LAUNCH_STATE_TAB_ITEMS = toTabItems(POST_LAUNCH_STATE_OPTIONS);
const WINDOW_ENGINE_SELECT_OPTIONS = toSelectOptions(WINDOW_ENGINE_OPTIONS);
const WINDOW_LAUNCH_ARGS_SELECT_OPTIONS = toSelectOptions(
  WINDOW_LAUNCH_ARGS_MODE_OPTIONS
);
const EMU_LOCK_WINDOW_TAB_ITEMS = toTabItems(EMU_LOCK_WINDOW_OPTIONS);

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
    lines.push(
      evidence.length > 0
        ? `依据：${evidence.join(", ")}`
        : "依据：未命中引擎目录特征"
    );
    const warnings = fp.warnings ?? [];
    if (warnings.length > 0) lines.push(`警告：${warnings.join("；")}`);
    const suggestions = fp.suggestions ?? [];
    if (suggestions.length > 0) lines.push(`建议：${suggestions.join("；")}`);
  }
  const live = data.live_processes ?? [];
  if (live.length > 0) {
    const summary = live
      .map((proc) => {
        const args =
          proc.safe_args.length > 0 ? proc.safe_args.join(" ") : "(无安全参数)";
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
        `能力：改分辨率 ${formatFlagLabel(
          cap.supports_android_resolution
        )} · 读分辨率 ${formatFlagLabel(
          cap.supports_read_resolution
        )} · 锁定窗口 ${formatFlagLabel(
          cap.supports_lock_window
        )} · 宿主 Win32 ${formatFlagLabel(cap.supports_host_win32)}`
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
      data-active={active ? "true" : "false"}
      aria-pressed={active}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="gab-chip h-7 max-w-full cursor-pointer px-3 py-1 text-xs font-medium"
    >
      <span className="truncate">{label}</span>
    </button>
  );
}

/**
 * Controlled PC & Emulator window control and resolution calibration panel.
 * Always receives the live draft `platform` and `value` from its parent (`GameModal`
 * or `ProcessDetailView`) so saving is strictly atomic with zero split-brain races.
 * Read-only probe and live window test actions remain directly accessible.
 */
export function GameWindowPanel({
  value,
  platform,
  gameName = "",
  execPath = "",
  emulatorDir = "",
  emulatorIndex = 0,
  processNames = [],
  disabled = false,
  active = true,
  surface = "z2",
  onChange,
}: GameWindowPanelProps) {
  const toast = useToast();
  const idBase = useId();
  const targetWidthId = `${idBase}-pc-w`;
  const targetHeightId = `${idBase}-pc-h`;
  const pcPosXId = `${idBase}-pc-x`;
  const pcPosYId = `${idBase}-pc-y`;
  const emuWidthId = `${idBase}-emu-w`;
  const emuHeightId = `${idBase}-emu-h`;
  const emuDpiId = `${idBase}-emu-dpi`;
  const hostWidthId = `${idBase}-host-w`;
  const hostHeightId = `${idBase}-host-h`;
  const hostPosXId = `${idBase}-host-x`;
  const hostPosYId = `${idBase}-host-y`;
  const launchArgsId = `${idBase}-launch-args`;
  const surfaceClass =
    surface === "z3" ? "bg-surface-2" : "bg-surface-1";

  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [monitors, setMonitors] = useState<WindowMonitorInfo[]>([]);

  const isPc = platform === "pc";
  const cfg: WindowControlConfig = useMemo(
    () => ({ ...createDefaultWindowControl(), ...value }),
    [value]
  );

  // Clear stale probe/test output when switching platform (PC <-> Emulator).
  useEffect(() => {
    setProbeResult(null);
    setTestResult(null);
  }, [platform]);

  // Load real monitor topology whenever visible.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void fetchWindowMonitorsSafe().then((list) => {
      if (!cancelled) setMonitors(list);
    });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const patch = useCallback(
    (partial: Partial<WindowControlConfig>) => {
      onChange({ ...cfg, ...partial });
    },
    [cfg, onChange]
  );

  const processNamesCsv = useMemo(
    () => processNames.join(","),
    [processNames]
  );

  const handleProbe = useCallback(async () => {
    if (busyAction !== null || disabled) return;
    setBusyAction("probe");
    try {
      if (isPc) {
        const res = await probePcLaunch({
          exec_path: execPath.trim(),
          process_names: processNamesCsv || undefined,
        });
        setProbeResult({ kind: "pc", data: res });
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "启动参数自查失败",
            description: res.error || "未能完成探测",
          });
        }
      } else {
        const res = await probeEmulatorWindow({
          emu_dir: emulatorDir.trim(),
          index: emulatorIndex,
          process_names: processNamesCsv || undefined,
        });
        setProbeResult({ kind: "emulator", data: res });
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "探测模拟器能力失败",
            description: res.error || "未能完成探测",
          });
        }
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: isPc ? "启动参数自查失败" : "探测模拟器能力失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [
    busyAction,
    disabled,
    emulatorDir,
    emulatorIndex,
    execPath,
    isPc,
    processNamesCsv,
    toast,
  ]);

  const handleTest = useCallback(async () => {
    if (busyAction !== null || disabled) return;
    setBusyAction("test");
    try {
      if (isPc) {
        const res = await testPcWindow({
          name: gameName,
          game_exec_path: execPath.trim(),
          game_process_names: [...processNames],
          window_control: cfg,
        });
        setTestResult({ kind: "pc", data: res });
        if (res.success === false) {
          toast.push({
            tone: "error",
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
          if (
            typeof res.client_w === "number" &&
            typeof res.client_h === "number"
          ) {
            parts.push(`客户区 ${res.client_w}×${res.client_h}`);
          }
          if (res.degraded) parts.push("已降级处理");
          toast.push({
            tone: res.degraded || res.found === false ? "warning" : "success",
            title: "窗口定位测试完成",
            description: parts.join(" · ") || "已完成窗口定位测试",
          });
        }
      } else {
        const res = await testEmulatorWindow({
          name: gameName,
          emulator_dir: emulatorDir.trim(),
          emulator_index: emulatorIndex,
          game_process_names: [...processNames],
          window_control: cfg,
        });
        setTestResult({ kind: "emulator", data: res });
        if (res.success === false) {
          toast.push({
            tone: "error",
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
          if (res.degraded) parts.push("已降级处理");
          toast.push({
            tone: res.degraded || res.found === false ? "warning" : "success",
            title: "模拟器启动与定位测试完成",
            description: parts.join(" · ") || "已完成测试",
          });
        }
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: isPc ? "测试窗口定位失败" : "测试启动与定位失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [
    busyAction,
    cfg,
    disabled,
    emulatorDir,
    emulatorIndex,
    execPath,
    gameName,
    isPc,
    processNames,
    toast,
  ]);

  const busy = disabled || busyAction !== null;
  const probing = busyAction === "probe";
  const testing = busyAction === "test";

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
    () => buildMonitorSelectOptions(monitors, cfg.target_monitor),
    [monitors, cfg.target_monitor]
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
    <div className={`min-w-0 space-y-4 rounded-opt-lg p-4 ${surfaceClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-3">
        <GabBadge tone="neutral" size="sm" mono>
          {isPc ? "PC 引擎 / Win32 校准" : "模拟器分辨率 / 宿主校准"}
        </GabBadge>
        <div className="flex flex-wrap items-center gap-1.5">
          <GabButton
            size="sm"
            variant="secondary"
            onClick={() => void handleProbe()}
            disabled={busy}
          >
            {probing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-3 w-3" aria-hidden="true" />
            )}
            {isPc ? "自查启动参数" : "探测模拟器能力"}
          </GabButton>
          <GabButton
            size="sm"
            variant="secondary"
            onClick={() => void handleTest()}
            disabled={busy}
          >
            {testing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="h-3 w-3" aria-hidden="true" />
            )}
            {isPc ? "测试窗口定位" : "测试启动与定位"}
          </GabButton>
        </div>
      </div>

      {probeResult ? (
        <div className="border-b border-divider pb-3 font-mono text-xs text-ink-secondary">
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
            <GabButton
              size="sm"
              variant="ghost"
              iconOnly
              onClick={() => setProbeResult(null)}
              aria-label="关闭探测结果"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </GabButton>
          </div>
          {probeResult.kind === "pc" &&
          !probeFailed &&
          (pcSafeLive || showPcEnginePresets) ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 pt-1 font-sans">
              {pcSafeLive ? (
                <GabButton
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    patch({
                      custom_launch_args: pcSafeLive.safe_args.join(" "),
                    });
                    toast.push({
                      tone: "success",
                      title: "已填入安全窗口参数",
                      description: pcSafeLive.name,
                    });
                  }}
                  disabled={busy}
                >
                  填入安全窗口参数
                </GabButton>
              ) : null}
              {showPcEnginePresets ? (
                <>
                  <GabButton
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      patch({
                        window_mode: "borderless",
                        target_width: 1280,
                        target_height: 720,
                      });
                      toast.success("已套用 1280×720 无边框预设");
                    }}
                    disabled={busy}
                  >
                    套用 1280×720 无边框
                  </GabButton>
                  <GabButton
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      patch({
                        window_mode: "borderless",
                        target_width: 1920,
                        target_height: 1080,
                      });
                      toast.success("已套用 1920×1080 无边框预设");
                    }}
                    disabled={busy}
                  >
                    套用 1920×1080 无边框
                  </GabButton>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {testResult ? (
        <div className="border-b border-divider pb-3 font-mono text-xs text-ink-secondary">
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
            <GabButton
              size="sm"
              variant="ghost"
              iconOnly
              onClick={() => setTestResult(null)}
              aria-label="关闭测试结果"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </GabButton>
          </div>
        </div>
      ) : null}

      {/* Section A · 生效范围与分辨率 */}
      <section className="min-w-0 space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="生效范围">
            <OpticalSelect<WindowControlConfig["apply_scope"]>
              options={WINDOW_SCOPE_SELECT_OPTIONS}
              value={cfg.apply_scope}
              onChange={(next) => patch({ apply_scope: next })}
              surface={surface}
              ariaLabel="窗口控制生效范围"
              disabled={busy}
              size="md"
              className="w-full"
              triggerClassName="w-full"
            />
          </Field>
          <Field label="目标显示器">
            <OpticalSelect<string>
              options={monitorSelectOptions}
              value={String(cfg.target_monitor)}
              onChange={(next) =>
                patch({ target_monitor: parseNonNegativeInt(next) })
              }
              surface={surface}
              ariaLabel="目标显示器"
              disabled={busy}
              size="md"
              className="w-full"
              triggerClassName="w-full"
            />
          </Field>
        </div>

        {!isPc ? (
          <div className="divide-y divide-divider">
            <SwitchRow
              label="冷启动前同步 Android 分辨率与 DPI"
              checked={cfg.emu_sync_resolution}
              disabled={busy}
              onChange={(next) => patch({ emu_sync_resolution: next })}
            />
          </div>
        ) : null}

        <Field label={isPc ? "目标分辨率预设" : "模拟器分辨率 / DPI 预设"}>
          <div className="flex flex-wrap gap-1.5">
            {isPc
              ? PC_RESOLUTION_PRESETS.map((preset) => {
                  const isActive =
                    `${cfg.target_width}x${cfg.target_height}` === preset.value;
                  return (
                    <PresetChip
                      key={preset.value}
                      active={isActive}
                      label={preset.label}
                      title={preset.description}
                      disabled={busy}
                      onClick={() => {
                        const { width, height } = parsePcResolutionPreset(
                          preset.value
                        );
                        patch({
                          target_width: width,
                          target_height: height,
                          ...(width > 0 && cfg.window_mode === "keep"
                            ? { window_mode: "borderless" as const }
                            : {}),
                        });
                      }}
                    />
                  );
                })
              : EMU_RESOLUTION_PRESETS.map((preset) => {
                  const isActive =
                    `${cfg.emu_android_width}x${cfg.emu_android_height}@${cfg.emu_android_dpi}` ===
                    preset.value;
                  return (
                    <PresetChip
                      key={preset.value}
                      active={isActive}
                      label={preset.label}
                      title={preset.description}
                      disabled={busy || !cfg.emu_sync_resolution}
                      onClick={() => {
                        const { width, height, dpi } =
                          parseEmuResolutionPreset(preset.value);
                        patch({
                          emu_android_width: width,
                          emu_android_height: height,
                          emu_android_dpi: dpi,
                        });
                      }}
                    />
                  );
                })}
          </div>
        </Field>

        {isPc ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field
              label="目标宽度"
              htmlFor={targetWidthId}
              className="min-w-0"
            >
              <OpticalInput
                id={targetWidthId}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={cfg.target_width}
                disabled={busy}
                onChange={(event) =>
                  patch({
                    target_width: parseNonNegativeInt(event.target.value),
                  })
                }
                surface={surface}
                aria-label="目标宽度"
                className="optical-tabular font-mono text-xs"
              />
            </Field>
            <Field
              label="目标高度"
              htmlFor={targetHeightId}
              className="min-w-0"
            >
              <OpticalInput
                id={targetHeightId}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={cfg.target_height}
                disabled={busy}
                onChange={(event) =>
                  patch({
                    target_height: parseNonNegativeInt(event.target.value),
                  })
                }
                surface={surface}
                aria-label="目标高度"
                className="optical-tabular font-mono text-xs"
              />
            </Field>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field
              label="Android 宽度"
              htmlFor={emuWidthId}
              className="min-w-0"
            >
              <OpticalInput
                id={emuWidthId}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={cfg.emu_android_width}
                disabled={busy || !cfg.emu_sync_resolution}
                onChange={(event) =>
                  patch({
                    emu_android_width: parseNonNegativeInt(event.target.value),
                  })
                }
                surface={surface}
                aria-label="Android 宽度"
                className="optical-tabular font-mono text-xs"
              />
            </Field>
            <Field
              label="Android 高度"
              htmlFor={emuHeightId}
              className="min-w-0"
            >
              <OpticalInput
                id={emuHeightId}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={cfg.emu_android_height}
                disabled={busy || !cfg.emu_sync_resolution}
                onChange={(event) =>
                  patch({
                    emu_android_height: parseNonNegativeInt(event.target.value),
                  })
                }
                surface={surface}
                aria-label="Android 高度"
                className="optical-tabular font-mono text-xs"
              />
            </Field>
            <Field
              label="Android DPI"
              htmlFor={emuDpiId}
              className="min-w-0"
            >
              <OpticalInput
                id={emuDpiId}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={cfg.emu_android_dpi}
                disabled={busy || !cfg.emu_sync_resolution}
                onChange={(event) =>
                  patch({
                    emu_android_dpi: parseNonNegativeInt(event.target.value),
                  })
                }
                surface={surface}
                aria-label="Android DPI"
                className="optical-tabular font-mono text-xs"
              />
            </Field>
          </div>
        )}
      </section>

      {/* Section B · 窗口形态与启动参数 */}
      <section className="min-w-0 space-y-3 border-t border-divider pt-4">
        {isPc ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="窗口模式">
              <div className={busy ? "pointer-events-none opacity-60" : ""}>
                <GabTabs
                  items={WINDOW_MODE_TAB_ITEMS}
                  value={cfg.window_mode}
                  onChange={(id) => {
                    if (!busy) {
                      patch({
                        window_mode: id as WindowControlConfig["window_mode"],
                      });
                    }
                  }}
                  variant="segmented"
                  size="sm"
                  ariaLabel="窗口模式"
                />
              </div>
            </Field>
            <Field label="启动后窗口状态">
              <div className={busy ? "pointer-events-none opacity-60" : ""}>
                <GabTabs
                  items={POST_LAUNCH_STATE_TAB_ITEMS}
                  value={cfg.post_launch_state}
                  onChange={(id) => {
                    if (!busy) {
                      patch({
                        post_launch_state:
                          id as WindowControlConfig["post_launch_state"],
                      });
                    }
                  }}
                  variant="segmented"
                  size="sm"
                  ariaLabel="启动后窗口状态"
                />
              </div>
            </Field>
            <Field label="引擎识别提示">
              <OpticalSelect<WindowControlConfig["engine_hint"]>
                options={WINDOW_ENGINE_SELECT_OPTIONS}
                value={cfg.engine_hint}
                onChange={(next) =>
                  patch({
                    engine_hint: next,
                    ...(next !== "auto" &&
                    next !== "custom" &&
                    cfg.window_mode === "keep"
                      ? { window_mode: "borderless" as const }
                      : {}),
                  })
                }
                surface={surface}
                ariaLabel="引擎识别提示"
                disabled={busy}
                size="md"
                className="w-full"
                triggerClassName="w-full"
              />
            </Field>
            <Field label="启动参数模式">
              <OpticalSelect<WindowControlConfig["launch_args_mode"]>
                options={WINDOW_LAUNCH_ARGS_SELECT_OPTIONS}
                value={cfg.launch_args_mode}
                onChange={(next) => patch({ launch_args_mode: next })}
                surface={surface}
                ariaLabel="启动参数模式"
                disabled={busy}
                size="md"
                className="w-full"
                triggerClassName="w-full"
              />
            </Field>
            <div className="min-w-0 md:col-span-2">
              <Field label="附加 / 自定义 CLI 参数" htmlFor={launchArgsId}>
                <OpticalInput
                  id={launchArgsId}
                  type="text"
                  value={cfg.custom_launch_args}
                  disabled={busy}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="例如 -popupwindow -nolog"
                  onChange={(event) =>
                    patch({ custom_launch_args: event.target.value })
                  }
                  surface={surface}
                  aria-label="自定义启动参数"
                  className="font-mono text-xs"
                />
              </Field>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="宿主窗口锁定模式">
              <div
                className={
                  busy || !cfg.emu_sync_resolution
                    ? "pointer-events-none opacity-60"
                    : ""
                }
              >
                <GabTabs
                  items={EMU_LOCK_WINDOW_TAB_ITEMS}
                  value={cfg.emu_lock_window}
                  onChange={(id) => {
                    if (!busy && cfg.emu_sync_resolution) {
                      patch({
                        emu_lock_window:
                          id as WindowControlConfig["emu_lock_window"],
                      });
                    }
                  }}
                  variant="segmented"
                  size="sm"
                  ariaLabel="模拟器宿主窗口锁定模式"
                />
              </div>
            </Field>
            <Field label="启动后窗口状态">
              <div className={busy ? "pointer-events-none opacity-60" : ""}>
                <GabTabs
                  items={POST_LAUNCH_STATE_TAB_ITEMS}
                  value={cfg.post_launch_state}
                  onChange={(id) => {
                    if (!busy) {
                      patch({
                        post_launch_state:
                          id as WindowControlConfig["post_launch_state"],
                      });
                    }
                  }}
                  variant="segmented"
                  size="sm"
                  ariaLabel="启动后窗口状态"
                />
              </div>
            </Field>
          </div>
        )}
      </section>

      {/* Section C · Win32 坐标校准 */}
      <section className="min-w-0 space-y-3 border-t border-divider pt-4">
        <div className="divide-y divide-divider">
          <SwitchRow
            label={isPc ? "强制 Win32 窗口校准" : "宿主窗口 Win32 校准"}
            checked={cfg.win32_enforce}
            disabled={busy}
            onChange={(next) => patch({ win32_enforce: next })}
          />
        </div>
        <div
          className={`grid gap-3 ${
            isPc ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"
          } ${!cfg.win32_enforce ? "opacity-60" : ""}`.trim()}
        >
          {!isPc ? (
            <>
              <Field
                label="宿主窗口宽度"
                htmlFor={hostWidthId}
                className="min-w-0"
              >
                <OpticalInput
                  id={hostWidthId}
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={cfg.target_width}
                  disabled={busy || !cfg.win32_enforce}
                  onChange={(event) =>
                    patch({
                      target_width: parseNonNegativeInt(event.target.value),
                    })
                  }
                  surface={surface}
                  aria-label="宿主窗口宽度"
                  className="optical-tabular font-mono text-xs"
                />
              </Field>
              <Field
                label="宿主窗口高度"
                htmlFor={hostHeightId}
                className="min-w-0"
              >
                <OpticalInput
                  id={hostHeightId}
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={cfg.target_height}
                  disabled={busy || !cfg.win32_enforce}
                  onChange={(event) =>
                    patch({
                      target_height: parseNonNegativeInt(event.target.value),
                    })
                  }
                  surface={surface}
                  aria-label="宿主窗口高度"
                  className="optical-tabular font-mono text-xs"
                />
              </Field>
            </>
          ) : null}
          <Field
            label="窗口 X 坐标（留空自动）"
            htmlFor={isPc ? pcPosXId : hostPosXId}
            className="min-w-0"
          >
            <OpticalInput
              id={isPc ? pcPosXId : hostPosXId}
              type="number"
              step={1}
              inputMode="numeric"
              value={cfg.pos_x ?? ""}
              disabled={busy || !cfg.win32_enforce}
              placeholder="自动"
              onChange={(event) =>
                patch({ pos_x: parseNullableInt(event.target.value) })
              }
              surface={surface}
              aria-label="窗口 X 坐标"
              className="optical-tabular font-mono text-xs"
            />
          </Field>
          <Field
            label="窗口 Y 坐标（留空自动）"
            htmlFor={isPc ? pcPosYId : hostPosYId}
            className="min-w-0"
          >
            <OpticalInput
              id={isPc ? pcPosYId : hostPosYId}
              type="number"
              step={1}
              inputMode="numeric"
              value={cfg.pos_y ?? ""}
              disabled={busy || !cfg.win32_enforce}
              placeholder="自动"
              onChange={(event) =>
                patch({ pos_y: parseNullableInt(event.target.value) })
              }
              surface={surface}
              aria-label="窗口 Y 坐标"
              className="optical-tabular font-mono text-xs"
            />
          </Field>
        </div>
      </section>
    </div>
  );
}

export default GameWindowPanel;
