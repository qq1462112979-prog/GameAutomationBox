import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  Search,
  XCircle,
} from "lucide-react";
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
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { ModalShell, useToast } from "../overlay/index.js";
import {
  describeError,
  Field,
  InlinePairGrid,
  InlineSwitchField,
  OpticalToggle,
} from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabTabs,
  OpticalInput,
  ResolutionInput,
  type GabTabItem,
  type ResolutionPresetOption,
} from "../ui/index.js";
import {
  createDefaultWindowControl,
  EMU_LOCK_WINDOW_OPTIONS,
  EMU_RESOLUTION_PRESETS,
  PC_RESOLUTION_PRESETS,
  POST_LAUNCH_STATE_OPTIONS,
  WINDOW_ENGINE_OPTIONS,
  WINDOW_LAUNCH_ARGS_MODE_OPTIONS,
  WINDOW_MODE_OPTIONS,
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
   * Panel surface elevation: `"none"` blends directly on Z0 canvas (`ProcessDetailView`),
   * `"z2"` (default) wraps on `bg-surface-1`, and `"z3"` wraps on `bg-surface-2` inside modals.
   */
  surface?: "none" | "z2" | "z3";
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

function formatMonitorSize(monitor: WindowMonitorInfo | undefined): string {
  if (!monitor) return "";
  return monitor.width > 0 && monitor.height > 0
    ? ` (${monitor.width}×${monitor.height})`
    : "";
}

/**
 * Builds unified dropdown options combining enable/disable (`"off"`) and
 * target monitor selection (`"0"` default primary, `"1".."N"` enumerated displays).
 * Avoids duplicating "主显示器" when a single display is enumerated at index 1.
 */
function buildWindowControlSelectOptions(
  monitors: readonly WindowMonitorInfo[],
  selectedIndex: number
): OpticalSelectOption<string>[] {
  const options: OpticalSelectOption<string>[] = [
    { value: "off", label: "不启用" },
  ];
  const seen = new Set<string>(["off"]);
  const normalizedSelected = Math.max(0, Math.trunc(selectedIndex || 0));

  const zeroMonitor = monitors.find((m) => Math.trunc(m.index) === 0);
  const primaryMonitor = monitors.find((m) => m.is_primary) ?? zeroMonitor;
  const nonZeroMonitors = monitors.filter((m) => Math.trunc(m.index) > 0);
  const singlePrimaryOnly =
    !zeroMonitor && nonZeroMonitors.length === 1 && Boolean(nonZeroMonitors[0]?.is_primary);

  if (zeroMonitor) {
    options.push({
      value: "0",
      label: `启用 · 主显示器${formatMonitorSize(zeroMonitor)}`,
    });
    seen.add("0");
  } else if (singlePrimaryOnly) {
    options.push({
      value: "0",
      label: `启用 · 主显示器${formatMonitorSize(nonZeroMonitors[0])}`,
    });
    seen.add("0");
  } else {
    options.push({
      value: "0",
      label: primaryMonitor
        ? `启用 · 跟随默认主屏${formatMonitorSize(primaryMonitor)}`
        : "启用 · 跟随默认主屏",
    });
    seen.add("0");
  }

  for (const monitor of nonZeroMonitors) {
    const idx = Math.max(1, Math.trunc(monitor.index));
    if (singlePrimaryOnly && idx !== normalizedSelected) continue;
    const key = String(idx);
    if (seen.has(key)) continue;
    seen.add(key);
    const primaryTag = monitor.is_primary ? " · 主屏" : "";
    options.push({
      value: key,
      label: `启用 · 显示器 ${idx}${primaryTag}${formatMonitorSize(monitor)}`,
    });
  }

  const selectedKey = String(normalizedSelected);
  if (!seen.has(selectedKey)) {
    options.push({
      value: selectedKey,
      label: `启用 · 显示器 ${selectedKey}`,
    });
  }
  return options;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function extractWindowGeometry(win: Partial<WindowInfo> | undefined): {
  frame: string | null;
  position: string | null;
  client: string | null;
} {
  if (!win) return { frame: null, position: null, client: null };
  const geo = win as WindowGeometryLike;
  const winW = finiteNumberOrNull(geo.window_w);
  const winH = finiteNumberOrNull(geo.window_h);
  const left = finiteNumberOrNull(geo.window_x) ?? finiteNumberOrNull(geo.left);
  const top = finiteNumberOrNull(geo.window_y) ?? finiteNumberOrNull(geo.top);
  const clientW =
    finiteNumberOrNull(geo.client_w) ?? finiteNumberOrNull(geo.client_width);
  const clientH =
    finiteNumberOrNull(geo.client_h) ?? finiteNumberOrNull(geo.client_height);
  return {
    frame: winW !== null && winH !== null ? `${winW} × ${winH}` : null,
    position: left !== null && top !== null ? `(${left}, ${top})` : null,
    client: clientW !== null && clientH !== null ? `${clientW} × ${clientH}` : null,
  };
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

const PC_RESOLUTION_PRESET_OPTIONS: ResolutionPresetOption[] =
  PC_RESOLUTION_PRESETS.map((preset) => {
    const { width, height } = parsePcResolutionPreset(preset.value);
    return {
      value: preset.value,
      label: preset.label,
      description: preset.description,
      width,
      height,
    };
  });

const EMU_RESOLUTION_PRESET_OPTIONS: ResolutionPresetOption[] =
  EMU_RESOLUTION_PRESETS.map((preset) => {
    const { width, height, dpi } = parseEmuResolutionPreset(preset.value);
    return {
      value: preset.value,
      label: preset.label,
      description: preset.description,
      width,
      height,
      dpi,
    };
  });

function ReportKvRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <span className="gab-type-field-label shrink-0 text-ink-muted">
        {label}
      </span>
      <span
        className={
          mono
            ? "min-w-0 break-all font-mono text-xs text-ink-primary optical-tabular sm:text-right"
            : "min-w-0 break-words gab-type-body sm:text-right"
        }
      >
        {value}
      </span>
    </div>
  );
}

function CapabilityPill({
  label,
  supported,
}: {
  label: string;
  supported: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-opt-md bg-surface-2 px-3 py-2">
      <span className="gab-type-field-label text-ink-secondary">{label}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
          supported
            ? "bg-status-success/15 text-status-success"
            : "bg-surface-3 text-ink-muted"
        }`}
      >
        {supported ? "支持" : "不支持"}
      </span>
    </div>
  );
}

function ReportStatusBanner({
  tone,
  title,
  description,
}: {
  tone: "success" | "warning" | "error";
  title: string;
  description?: string;
}) {
  const Icon =
    tone === "success"
      ? CheckCircle2
      : tone === "warning"
        ? AlertTriangle
        : XCircle;
  const toneClass =
    tone === "success"
      ? "bg-status-success/10 text-status-success"
      : tone === "warning"
        ? "bg-status-warning/10 text-status-warning"
        : "bg-status-danger/10 text-status-danger";
  return (
    <div className={`flex items-start gap-2.5 rounded-opt-md px-3.5 py-2.5 ${toneClass}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-[13px] font-medium leading-5 text-ink-primary">
          {title}
        </p>
        {description ? (
          <p className="gab-type-desc leading-5 text-ink-secondary">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ProbeReportModal({
  result,
  busy,
  onClose,
  onApplySafeArgs,
  onApplyPcPreset,
}: {
  result: ProbeResult | null;
  busy: boolean;
  onClose: () => void;
  onApplySafeArgs: (args: string, procName: string) => void;
  onApplyPcPreset: (width: number, height: number) => void;
}) {
  const isPc = result?.kind === "pc";
  const failed = result ? result.data.success === false : false;

  const pcData = result?.kind === "pc" ? result.data : null;
  const emuData = result?.kind === "emulator" ? result.data : null;

  const pcSafeLive =
    pcData && pcData.success !== false
      ? (pcData.live_processes ?? []).find(
          (proc) => proc.has_safe_args && proc.safe_args.length > 0
        )
      : undefined;
  const pcEngine =
    pcData && pcData.success !== false ? pcData.fingerprint?.engine ?? "" : "";
  const showPcEnginePresets = pcEngine === "unity" || pcEngine === "unreal";

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {pcSafeLive ? (
          <GabButton
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              onApplySafeArgs(pcSafeLive.safe_args.join(" "), pcSafeLive.name)
            }
          >
            填入安全窗口参数
          </GabButton>
        ) : null}
        {showPcEnginePresets ? (
          <>
            <GabButton
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => onApplyPcPreset(1280, 720)}
            >
              套用 1280×720 无边框
            </GabButton>
            <GabButton
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => onApplyPcPreset(1920, 1080)}
            >
              套用 1920×1080 无边框
            </GabButton>
          </>
        ) : null}
      </div>
      <GabButton size="sm" variant="primary" onClick={onClose}>
        关闭
      </GabButton>
    </div>
  );

  return (
    <ModalShell
      open={result !== null}
      onClose={onClose}
      size="md"
      variant="glass"
      eyebrow={isPc ? "LAUNCH DIAGNOSTICS" : "EMULATOR CAPABILITIES"}
      title={isPc ? "启动参数与引擎自查报告" : "模拟器能力探测报告"}
      description={
        isPc
          ? "基于可执行文件特征与实时运行进程的只读检测结果"
          : "基于本地模拟器控制台接口与实例配置的只读探测结果"
      }
      footer={footer}
    >
      {result === null ? null : failed ? (
        <ReportStatusBanner
          tone="error"
          title={isPc ? "启动参数自查失败" : "模拟器能力探测失败"}
          description={result.data.error || "未能完成探测，请检查路径配置后重试"}
        />
      ) : emuData ? (
        <div className="optical-subhead-scope space-y-5">
          {emuData.capabilities ? (
            <div className="space-y-3">
              <ReportStatusBanner
                tone={
                  emuData.capabilities.detected && emuData.capabilities.console_verified
                    ? "success"
                    : "warning"
                }
                title={
                  emuData.capabilities.detected
                    ? `${emuData.capabilities.driver_label} · ${
                        emuData.capabilities.console_verified ? "控制台已验证" : "控制台未验证"
                      }`
                    : `未检测到受支持的模拟器控制台（${emuData.capabilities.driver_label}）`
                }
                description={
                  emuData.capabilities.warnings.length > 0
                    ? emuData.capabilities.warnings.join("；")
                    : undefined
                }
              />

              <div className="space-y-2.5">
                <h4 className="gab-type-subhead">控制台与支持能力</h4>
                <div className="space-y-2 rounded-opt-md bg-surface-1 px-3.5 py-3">
                  <ReportKvRow
                    label="驱动标识"
                    value={emuData.capabilities.driver_name}
                    mono
                  />
                  <ReportKvRow
                    label="控制台路径"
                    value={emuData.capabilities.console_exe || "未定位 console.exe"}
                    mono
                  />
                </div>
                {emuData.capabilities.detected ? (
                  <div className="grid grid-cols-2 gap-2">
                    <CapabilityPill
                      label="修改分辨率"
                      supported={emuData.capabilities.supports_android_resolution}
                    />
                    <CapabilityPill
                      label="读取分辨率"
                      supported={emuData.capabilities.supports_read_resolution}
                    />
                    <CapabilityPill
                      label="锁定窗口"
                      supported={emuData.capabilities.supports_lock_window}
                    />
                    <CapabilityPill
                      label="宿主 Win32"
                      supported={emuData.capabilities.supports_host_win32}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {emuData.instance ? (
            <div className="space-y-2.5">
              <h4 className="gab-type-subhead">当前实例快照</h4>
              {(() => {
                const inst = emuData.instance;
                const geo = extractWindowGeometry(inst.window);
                return (
                  <div className="space-y-2 rounded-opt-md bg-surface-1 px-3.5 py-3">
                    <ReportKvRow
                      label="目标实例"
                      value={`#${inst.index} ${inst.instance_name || "（未命名）"}`}
                    />
                    <ReportKvRow
                      label="运行状态"
                      value={
                        inst.is_running ? `运行中（PID ${inst.pid}）` : "未运行"
                      }
                    />
                    <ReportKvRow
                      label="Android 分辨率"
                      value={`${inst.android_width} × ${inst.android_height} @ ${inst.android_dpi} DPI`}
                      mono
                    />
                    {geo.frame ? (
                      <ReportKvRow label="宿主外框" value={geo.frame} mono />
                    ) : null}
                    {geo.client ? (
                      <ReportKvRow label="宿主客户区" value={geo.client} mono />
                    ) : null}
                    {geo.position ? (
                      <ReportKvRow label="窗口坐标" value={geo.position} mono />
                    ) : null}
                  </div>
                );
              })()}
            </div>
          ) : null}
        </div>
      ) : pcData ? (
        <div className="optical-subhead-scope space-y-5">
          {pcData.fingerprint ? (
            <div className="space-y-2.5">
              <ReportStatusBanner
                tone={
                  pcData.fingerprint.has_launcher_risk ||
                  (pcData.fingerprint.warnings?.length ?? 0) > 0
                    ? "warning"
                    : "success"
                }
                title={`识别引擎：${pcData.fingerprint.engine_label}`}
                description={
                  pcData.fingerprint.has_launcher_risk
                    ? "检测到启动器或壳进程接管风险，建议启用 Win32 校准或直接指向游戏本体程序"
                    : pcData.fingerprint.warnings?.join("；") || undefined
                }
              />

              <h4 className="gab-type-subhead">可执行文件指纹</h4>
              <div className="space-y-2 rounded-opt-md bg-surface-1 px-3.5 py-3">
                <ReportKvRow
                  label="引擎类型"
                  value={`${pcData.fingerprint.engine_label} (${pcData.fingerprint.engine})`}
                />
                {pcData.fingerprint.target_exe ? (
                  <ReportKvRow
                    label="目标程序"
                    value={pcData.fingerprint.target_exe}
                    mono
                  />
                ) : null}
                {pcData.fingerprint.working_dir ? (
                  <ReportKvRow
                    label="工作目录"
                    value={pcData.fingerprint.working_dir}
                    mono
                  />
                ) : null}
                {pcData.fingerprint.is_shortcut ? (
                  <ReportKvRow
                    label="快捷方式参数"
                    value={pcData.fingerprint.shortcut_args || "（无）"}
                    mono
                  />
                ) : null}
                <ReportKvRow
                  label="识别依据"
                  value={
                    (pcData.fingerprint.evidence ?? []).length > 0
                      ? (pcData.fingerprint.evidence ?? []).join("、")
                      : "未命中引擎目录特征"
                  }
                />
              </div>

              {(pcData.fingerprint.suggestions ?? []).length > 0 ? (
                <div className="space-y-1 rounded-opt-md bg-surface-2 px-3.5 py-2.5">
                  <p className="gab-type-field-label text-ink-secondary">建议</p>
                  {(pcData.fingerprint.suggestions ?? []).map((item, idx) => (
                    <p key={idx} className="gab-type-desc leading-5">
                      {item}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {(pcData.live_processes ?? []).length > 0 ? (
            <div className="space-y-2.5">
              <h4 className="gab-type-subhead">实时运行进程</h4>
              <div className="space-y-2">
                {(pcData.live_processes ?? []).map((proc) => (
                  <div
                    key={proc.pid}
                    className="space-y-1.5 rounded-opt-md bg-surface-1 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="gab-type-field-label text-ink-primary">
                        {proc.name}
                      </span>
                      <span className="font-mono text-xs text-ink-muted optical-tabular">
                        PID {proc.pid}
                        {proc.has_redacted ? " · 含脱敏参数" : ""}
                      </span>
                    </div>
                    <p className="break-all font-mono text-xs leading-5 text-ink-secondary">
                      {proc.safe_args.length > 0
                        ? proc.safe_args.join(" ")
                        : "（未检测到可复用安全窗口参数）"}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </ModalShell>
  );
}

function TestReportModal({
  result,
  onClose,
}: {
  result: TestResult | null;
  onClose: () => void;
}) {
  const isPc = result?.kind === "pc";
  const failed = result ? result.data.success === false : false;
  const pcData = result?.kind === "pc" ? result.data : null;
  const emuData = result?.kind === "emulator" ? result.data : null;

  const tone: "success" | "warning" | "error" = failed
    ? "error"
    : result?.data.degraded || result?.data.found === false
      ? "warning"
      : "success";

  const statusTitle = failed
    ? isPc
      ? "PC 窗口定位测试失败"
      : "模拟器启动与定位测试失败"
    : result?.data.found === false
      ? "未定位到目标窗口"
      : result?.data.degraded
        ? "已定位窗口（部分策略降级）"
        : "窗口定位与校准成功";

  const statusDesc = failed
    ? result?.data.error ||
      (pcData?.reason ?? emuData?.message) ||
      "未能完成定位测试"
    : [
        result?.data.message,
        pcData?.reason,
        emuData?.prelaunch?.reason,
      ]
        .filter((s): s is string => Boolean(s && s.trim()))
        .join("；") || undefined;

  const emuGeo = emuData
    ? extractWindowGeometry(emuData.window ?? emuData.instance?.window)
    : { frame: null, position: null, client: null };

  return (
    <ModalShell
      open={result !== null}
      onClose={onClose}
      size="md"
      variant="glass"
      eyebrow="WINDOW TEST REPORT"
      title={isPc ? "PC 窗口定位测试结果" : "模拟器启动与定位测试结果"}
      description="本测试会在目标未运行时真实启动进程，并按当前配置执行窗口定位与校准"
      footer={
        <div className="flex justify-end">
          <GabButton size="sm" variant="primary" onClick={onClose}>
            关闭
          </GabButton>
        </div>
      }
    >
      {result === null ? null : (
        <div className="space-y-4">
          <ReportStatusBanner
            tone={tone}
            title={statusTitle}
            description={statusDesc}
          />

          {!failed && emuData ? (
            <div className="space-y-2 rounded-opt-md bg-surface-1 px-3.5 py-3">
              <ReportKvRow
                label="窗口定位"
                value={emuData.found ? "已定位窗口" : "未定位到窗口"}
              />
              {typeof emuData.already_running === "boolean" ? (
                <ReportKvRow
                  label="启动方式"
                  value={emuData.already_running ? "复用已运行实例" : "新建冷启动"}
                />
              ) : null}
              {typeof emuData.pid === "number" && emuData.pid > 0 ? (
                <ReportKvRow label="进程 PID" value={String(emuData.pid)} mono />
              ) : null}
              {emuData.instance ? (
                <ReportKvRow
                  label="Android 分辨率"
                  value={`${emuData.instance.android_width} × ${emuData.instance.android_height} @ ${emuData.instance.android_dpi} DPI`}
                  mono
                />
              ) : null}
              {emuGeo.frame ? (
                <ReportKvRow label="宿主外框" value={emuGeo.frame} mono />
              ) : null}
              {emuGeo.client ? (
                <ReportKvRow label="宿主客户区" value={emuGeo.client} mono />
              ) : null}
              {emuGeo.position ? (
                <ReportKvRow label="窗口坐标" value={emuGeo.position} mono />
              ) : null}
            </div>
          ) : null}

          {!failed && pcData ? (
            <div className="space-y-2 rounded-opt-md bg-surface-1 px-3.5 py-3">
              <ReportKvRow
                label="窗口定位"
                value={pcData.found ? "已定位窗口" : "未定位到窗口"}
              />
              {pcData.title ? (
                <ReportKvRow label="窗口标题" value={pcData.title} />
              ) : null}
              {pcData.engine ? (
                <ReportKvRow label="识别引擎" value={pcData.engine} mono />
              ) : null}
              {typeof pcData.pid === "number" && pcData.pid > 0 ? (
                <ReportKvRow label="进程 PID" value={String(pcData.pid)} mono />
              ) : null}
              {typeof pcData.client_w === "number" &&
              typeof pcData.client_h === "number" ? (
                <ReportKvRow
                  label="客户区尺寸"
                  value={`${pcData.client_w} × ${pcData.client_h}`}
                  mono
                />
              ) : null}
              {typeof pcData.borderless === "boolean" ? (
                <ReportKvRow
                  label="无边框状态"
                  value={pcData.borderless ? "是" : "否"}
                />
              ) : null}
              {Array.isArray(pcData.cli_args) && pcData.cli_args.length > 0 ? (
                <ReportKvRow
                  label="注入 CLI 参数"
                  value={pcData.cli_args.join(" ")}
                  mono
                />
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </ModalShell>
  );
}

/**
 * Controlled PC & Emulator window control and resolution calibration panel.
 * Always receives the live draft `platform` and `value` from its parent (`GameModal`
 * or `ProcessDetailView`) so saving is strictly atomic with zero split-brain races.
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
  const emuSyncSwitchId = `${idBase}-emu-sync`;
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
  const controlSurface: "z2" | "z3" = surface === "z3" ? "z3" : "z2";
  const wrapperClass =
    surface === "none"
      ? "min-w-0 space-y-4"
      : surface === "z3"
        ? "min-w-0 space-y-4 rounded-opt-lg bg-surface-2 p-4"
        : "min-w-0 space-y-4 rounded-opt-lg bg-surface-1 p-4";

  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [monitors, setMonitors] = useState<WindowMonitorInfo[]>([]);

  const isPc = platform === "pc";
  const cfg: WindowControlConfig = useMemo(
    () => ({ ...createDefaultWindowControl(), ...value }),
    [value]
  );
  const enabled = cfg.apply_scope !== "off";

  useEffect(() => {
    setProbeResult(null);
    setTestResult(null);
  }, [platform]);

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
      } else {
        const res = await probeEmulatorWindow({
          emu_dir: emulatorDir.trim(),
          index: emulatorIndex,
          process_names: processNamesCsv || undefined,
        });
        setProbeResult({ kind: "emulator", data: res });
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
    if (busyAction !== null || disabled || !enabled) return;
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
      } else {
        const res = await testEmulatorWindow({
          name: gameName,
          emulator_dir: emulatorDir.trim(),
          emulator_index: emulatorIndex,
          game_process_names: [...processNames],
          window_control: cfg,
        });
        setTestResult({ kind: "emulator", data: res });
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
    enabled,
    execPath,
    gameName,
    isPc,
    processNames,
    toast,
  ]);

  const busy = disabled || busyAction !== null;
  const probing = busyAction === "probe";
  const testing = busyAction === "test";

  const windowControlSelectOptions = useMemo(
    () => buildWindowControlSelectOptions(monitors, cfg.target_monitor),
    [monitors, cfg.target_monitor]
  );

  const windowControlSelectValue = enabled
    ? String(Math.max(0, Math.trunc(cfg.target_monitor || 0)))
    : "off";

  const handleWindowControlSelect = useCallback(
    (next: string) => {
      if (next === "off") {
        patch({ apply_scope: "off" });
        return;
      }
      patch({
        apply_scope: "automation_only",
        target_monitor: parseNonNegativeInt(next),
      });
    },
    [patch]
  );

  return (
    <div className={wrapperClass}>
      {/* Unified Top Control Bar: Enable/Monitor selector + Diagnostics/Test triggers */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <Field
            label="窗口控制"
            layout="inline"
            labelClassName="sm:w-28 whitespace-nowrap"
          >
            <OpticalSelect<string>
              options={windowControlSelectOptions}
              value={windowControlSelectValue}
              onChange={handleWindowControlSelect}
              surface={controlSurface}
              ariaLabel="窗口控制"
              disabled={busy}
              size="md"
              className="w-full"
              triggerClassName="w-full"
            />
          </Field>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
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
            {isPc ? "自查参数" : "探测能力"}
          </GabButton>
          <GabButton
            size="sm"
            variant="secondary"
            title="若目标未运行，测试将真实启动进程并执行窗口定位"
            onClick={() => void handleTest()}
            disabled={busy || !enabled}
          >
            {testing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="h-3 w-3" aria-hidden="true" />
            )}
            测试定位
          </GabButton>
        </div>
      </div>

      {/* Collapsible Window Configuration Body (hidden cleanly when disabled) */}
      <OpticalCollapse open={enabled} allowOverflowWhenSettled>
        <div className="optical-subhead-scope space-y-5 pt-1">
          {!isPc ? (
            <>
              {/* a. Android Resolution & DPI (pre-launch console sync) */}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="gab-type-subhead">Android 分辨率与 DPI</h4>
                  <div className="flex items-center gap-2.5">
                    <label
                      htmlFor={emuSyncSwitchId}
                      className={`gab-type-desc select-none ${
                        busy ? "cursor-not-allowed opacity-55" : "cursor-pointer"
                      }`}
                    >
                      冷启动前同步
                    </label>
                    <OpticalToggle
                      id={emuSyncSwitchId}
                      checked={cfg.emu_sync_resolution}
                      disabled={busy}
                      ariaLabel="冷启动前同步 Android 分辨率与 DPI"
                      onChange={(next) => patch({ emu_sync_resolution: next })}
                    />
                  </div>
                </div>

                <OpticalCollapse
                  open={cfg.emu_sync_resolution}
                  allowOverflowWhenSettled
                >
                  <div className="pt-3">
                    <Field
                      label="目标分辨率"
                      htmlFor={emuWidthId}
                      layout="inline"
                      labelClassName="sm:w-28 whitespace-nowrap"
                    >
                      <ResolutionInput
                        width={cfg.emu_android_width}
                        height={cfg.emu_android_height}
                        dpi={cfg.emu_android_dpi}
                        widthId={emuWidthId}
                        heightId={emuHeightId}
                        dpiId={emuDpiId}
                        widthLabel="Android 宽度"
                        heightLabel="Android 高度"
                        dpiLabel="Android DPI"
                        widthPlaceholder="不改"
                        heightPlaceholder="不改"
                        dpiPlaceholder="不改"
                        presets={EMU_RESOLUTION_PRESET_OPTIONS}
                        presetsAriaLabel="选择 Android 分辨率预设"
                        surface={controlSurface}
                        disabled={busy}
                        onWidthChange={(next) =>
                          patch({ emu_android_width: next })
                        }
                        onHeightChange={(next) =>
                          patch({ emu_android_height: next })
                        }
                        onDpiChange={(next) => patch({ emu_android_dpi: next })}
                        onSelectPreset={(preset) =>
                          patch({
                            emu_android_width: preset.width,
                            emu_android_height: preset.height,
                            emu_android_dpi: preset.dpi ?? 0,
                          })
                        }
                      />
                    </Field>
                  </div>
                </OpticalCollapse>
              </div>

              {/* b. Desktop Host Window Behavior */}
              <div className="min-w-0 space-y-3.5">
                <h4 className="gab-type-subhead">桌面宿主窗口</h4>

                <Field
                  label="启动后窗口状态"
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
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

                <Field
                  label="宿主窗口锁定"
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <div className={busy ? "pointer-events-none opacity-60" : ""}>
                    <GabTabs
                      items={EMU_LOCK_WINDOW_TAB_ITEMS}
                      value={cfg.emu_lock_window}
                      onChange={(id) => {
                        if (!busy) {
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

                <InlineSwitchField
                  label="宿主窗口 Win32 尺寸与坐标校准"
                  checked={cfg.win32_enforce}
                  disabled={busy}
                  onChange={(next) => patch({ win32_enforce: next })}
                />

                <OpticalCollapse open={cfg.win32_enforce} allowOverflowWhenSettled>
                  <div className="space-y-3.5 pt-0.5">
                    <Field
                      label="宿主窗口尺寸"
                      htmlFor={hostWidthId}
                      layout="inline"
                      labelClassName="sm:w-28 whitespace-nowrap"
                    >
                      <ResolutionInput
                        width={cfg.target_width}
                        height={cfg.target_height}
                        widthId={hostWidthId}
                        heightId={hostHeightId}
                        widthLabel="宿主窗口宽度"
                        heightLabel="宿主窗口高度"
                        presets={PC_RESOLUTION_PRESET_OPTIONS}
                        presetsAriaLabel="选择宿主窗口尺寸预设"
                        surface={controlSurface}
                        disabled={busy}
                        onWidthChange={(next) => patch({ target_width: next })}
                        onHeightChange={(next) => patch({ target_height: next })}
                        onSelectPreset={(preset) =>
                          patch({
                            target_width: preset.width,
                            target_height: preset.height,
                          })
                        }
                      />
                    </Field>
                    <InlinePairGrid>
                      <Field
                        label="窗口 X 坐标"
                        htmlFor={hostPosXId}
                        layout="inline"
                        labelClassName="sm:w-28 whitespace-nowrap"
                      >
                        <OpticalInput
                          id={hostPosXId}
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={cfg.pos_x ?? ""}
                          disabled={busy}
                          placeholder="留空自动"
                          onChange={(event) =>
                            patch({ pos_x: parseNullableInt(event.target.value) })
                          }
                          surface={controlSurface}
                          aria-label="窗口 X 坐标"
                          className="optical-tabular font-mono text-xs"
                          suffix={<span className="gab-unit">px</span>}
                        />
                      </Field>
                      <Field
                        label="窗口 Y 坐标"
                        htmlFor={hostPosYId}
                        layout="inline"
                        labelClassName="sm:w-28 whitespace-nowrap"
                      >
                        <OpticalInput
                          id={hostPosYId}
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={cfg.pos_y ?? ""}
                          disabled={busy}
                          placeholder="留空自动"
                          onChange={(event) =>
                            patch({ pos_y: parseNullableInt(event.target.value) })
                          }
                          surface={controlSurface}
                          aria-label="窗口 Y 坐标"
                          className="optical-tabular font-mono text-xs"
                          suffix={<span className="gab-unit">px</span>}
                        />
                      </Field>
                    </InlinePairGrid>
                  </div>
                </OpticalCollapse>
              </div>
            </>
          ) : (
            <>
              {/* a. PC Target Display & Launch Args */}
              <div className="min-w-0 space-y-3.5">
                <h4 className="gab-type-subhead">目标画面与启动参数</h4>

                <Field
                  label="窗口模式"
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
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

                <Field
                  label="目标分辨率"
                  htmlFor={targetWidthId}
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
                  <ResolutionInput
                    width={cfg.target_width}
                    height={cfg.target_height}
                    widthId={targetWidthId}
                    heightId={targetHeightId}
                    widthLabel="目标宽度"
                    heightLabel="目标高度"
                    presets={PC_RESOLUTION_PRESET_OPTIONS}
                    presetsAriaLabel="选择目标分辨率预设"
                    surface={controlSurface}
                    disabled={busy}
                    onWidthChange={(next) => patch({ target_width: next })}
                    onHeightChange={(next) => patch({ target_height: next })}
                    onSelectPreset={(preset) =>
                      patch({
                        target_width: preset.width,
                        target_height: preset.height,
                        ...(preset.width > 0 && cfg.window_mode === "keep"
                          ? { window_mode: "borderless" as const }
                          : {}),
                      })
                    }
                  />
                </Field>

                <InlinePairGrid>
                  <Field
                    label="启动参数模式"
                    layout="inline"
                    labelClassName="sm:w-28 whitespace-nowrap"
                  >
                    <OpticalSelect<WindowControlConfig["launch_args_mode"]>
                      options={WINDOW_LAUNCH_ARGS_SELECT_OPTIONS}
                      value={cfg.launch_args_mode}
                      onChange={(next) => patch({ launch_args_mode: next })}
                      surface={controlSurface}
                      ariaLabel="启动参数模式"
                      disabled={busy}
                      size="md"
                      className="w-full"
                      triggerClassName="w-full"
                    />
                  </Field>
                  {cfg.launch_args_mode === "preset" ? (
                    <Field
                      label="引擎识别提示"
                      layout="inline"
                      labelClassName="sm:w-28 whitespace-nowrap"
                    >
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
                        surface={controlSurface}
                        ariaLabel="引擎识别提示"
                        disabled={busy}
                        size="md"
                        className="w-full"
                        triggerClassName="w-full"
                      />
                    </Field>
                  ) : null}
                </InlinePairGrid>

                <OpticalCollapse
                  open={cfg.launch_args_mode !== "none"}
                  allowOverflowWhenSettled
                >
                  <div className="pt-0.5">
                    <Field
                      label="自定义 CLI 参数"
                      htmlFor={launchArgsId}
                      layout="inline"
                      labelClassName="sm:w-28 whitespace-nowrap"
                    >
                      <OpticalInput
                        id={launchArgsId}
                        type="text"
                        value={cfg.custom_launch_args}
                        disabled={busy}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={
                          cfg.launch_args_mode === "preset"
                            ? "可选：追加在预设参数之后，例如 -nolog"
                            : "例如 -popupwindow -screen-width 1280"
                        }
                        onChange={(event) =>
                          patch({ custom_launch_args: event.target.value })
                        }
                        surface={controlSurface}
                        aria-label="自定义启动参数"
                        className="font-mono text-xs"
                      />
                    </Field>
                  </div>
                </OpticalCollapse>
              </div>

              {/* b. PC Post-Launch State & Win32 Calibration */}
              <div className="min-w-0 space-y-3.5">
                <h4 className="gab-type-subhead">启动后窗口与 Win32 校准</h4>

                <Field
                  label="启动后窗口状态"
                  layout="inline"
                  labelClassName="sm:w-28 whitespace-nowrap"
                >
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

                <InlineSwitchField
                  label="强制 Win32 窗口校准"
                  description="启动后按上方目标模式、尺寸与坐标校准窗口句柄"
                  checked={cfg.win32_enforce}
                  disabled={busy}
                  onChange={(next) => patch({ win32_enforce: next })}
                />

                <OpticalCollapse open={cfg.win32_enforce} allowOverflowWhenSettled>
                  <div className="pt-0.5">
                    <InlinePairGrid>
                      <Field
                        label="窗口 X 坐标"
                        htmlFor={pcPosXId}
                        layout="inline"
                        labelClassName="sm:w-28 whitespace-nowrap"
                      >
                        <OpticalInput
                          id={pcPosXId}
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={cfg.pos_x ?? ""}
                          disabled={busy}
                          placeholder="留空自动"
                          onChange={(event) =>
                            patch({ pos_x: parseNullableInt(event.target.value) })
                          }
                          surface={controlSurface}
                          aria-label="窗口 X 坐标"
                          className="optical-tabular font-mono text-xs"
                          suffix={<span className="gab-unit">px</span>}
                        />
                      </Field>
                      <Field
                        label="窗口 Y 坐标"
                        htmlFor={pcPosYId}
                        layout="inline"
                        labelClassName="sm:w-28 whitespace-nowrap"
                      >
                        <OpticalInput
                          id={pcPosYId}
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={cfg.pos_y ?? ""}
                          disabled={busy}
                          placeholder="留空自动"
                          onChange={(event) =>
                            patch({ pos_y: parseNullableInt(event.target.value) })
                          }
                          surface={controlSurface}
                          aria-label="窗口 Y 坐标"
                          className="optical-tabular font-mono text-xs"
                          suffix={<span className="gab-unit">px</span>}
                        />
                      </Field>
                    </InlinePairGrid>
                  </div>
                </OpticalCollapse>
              </div>
            </>
          )}
        </div>
      </OpticalCollapse>

      {/* Structured Probe & Test Report Modals */}
      <ProbeReportModal
        result={probeResult}
        busy={busy}
        onClose={() => setProbeResult(null)}
        onApplySafeArgs={(args, procName) => {
          patch({ custom_launch_args: args });
          toast.push({
            tone: "success",
            title: "已填入安全窗口参数",
            description: procName,
          });
        }}
        onApplyPcPreset={(width, height) => {
          patch({
            window_mode: "borderless",
            target_width: width,
            target_height: height,
          });
          toast.success(`已套用 ${width}×${height} 无边框预设`);
        }}
      />

      <TestReportModal
        result={testResult}
        onClose={() => setTestResult(null)}
      />
    </div>
  );
}

export default GameWindowPanel;
