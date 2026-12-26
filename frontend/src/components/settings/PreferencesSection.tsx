import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  FolderOpen,
  Loader2,
  Monitor,
  TriangleAlert,
} from "lucide-react";
import { pickDialogPath, saveGlobalSettings } from "../../api/client.js";
import type {
  BootAutostartStatus,
  CloseToTrayBehavior,
  GlobalPresetSettings,
  TrayStatus,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { OpticalSelect, type OpticalSelectOption } from "../../optical/react/index.js";
import {
  configStore,
  logStore,
  setSettings,
  updateOpticalSync,
  useSettings,
} from "../../store/index.js";
import {
  AutoSaveStatusIndicator,
} from "../tools/AutoSaveStatus.js";
import { useToast } from "../overlay/index.js";
import {
  Field,
  SectionGroup,
  SwitchRow,
  describeError,
} from "../ui/FormPrimitives.js";
import { GabButton, GabTabs, OpticalInput, type GabTabItem } from "../ui/index.js";

type NormalizedSettings = Required<GlobalPresetSettings>;
type UiDensityChoice = "comfortable" | "compact";

export interface PreferencesSectionProps {
  trayStatus: TrayStatus | null;
  autostartStatus: BootAutostartStatus | null;
  trayError: string | null;
  onRefreshTrayStatus: () => Promise<void>;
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

const CLOSE_BEHAVIOR_OPTIONS: readonly OpticalSelectOption<CloseToTrayBehavior>[] =
  [
    { value: "minimize_to_tray", label: "最小化到系统托盘" },
    { value: "ask", label: "每次询问" },
    { value: "exit", label: "直接退出应用" },
  ];

const UI_DENSITY_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "comfortable", label: "舒适" },
  { id: "compact", label: "紧凑" },
];

const TERMINAL_FONT_SIZE_OPTIONS: readonly OpticalSelectOption<string>[] =
  Array.from({ length: 8 }, (_, index) => {
    const px = 11 + index;
    return { value: String(px), label: `${px} px` };
  });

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
      Math.round(toNumber(source.max_log_lines, DEFAULT_SETTINGS.max_log_lines))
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

function applyDisplayPreferencesToDom(
  densityValue: unknown,
  fontSizeValue: number
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const density = normalizeUiDensity(densityValue);
  root.dataset.uiDensity = density;
  document.body.classList.toggle("density-compact", density === "compact");
  const fontSize = clampTerminalFontSize(fontSizeValue);
  root.style.setProperty("--gab-terminal-font-size", `${fontSize}px`);
  root.style.setProperty("--terminal-font-size", `${fontSize}px`);
}

/**
 * General application preferences: tray/autostart behavior, execution/logging
 * options, default emulator directory, and network proxy settings.
 * Restores committed display preferences on unmount so unsaved live previews never leak.
 */
export function PreferencesSection({
  trayStatus: _trayStatus,
  autostartStatus: _autostartStatus,
  trayError,
  onRefreshTrayStatus,
}: PreferencesSectionProps) {
  const serverSettings = useSettings();
  const toast = useToast();
  const baseId = useId();

  const normalizedServer = useMemo(
    () => normalizeSettings(serverSettings),
    [serverSettings]
  );
  const serverSignature = useMemo(
    () => JSON.stringify(normalizedServer),
    [normalizedServer]
  );

  const [draft, setDraft] = useState<NormalizedSettings>(normalizedServer);
  const draftRef = useRef<NormalizedSettings>(normalizedServer);
  const [maxLogLinesText, setMaxLogLinesText] = useState(() =>
    String(normalizedServer.max_log_lines)
  );
  const [pickingDir, setPickingDir] = useState(false);
  const [autostartWarning, setAutostartWarning] = useState<string | null>(null);

  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);
  const dirty = draftSignature !== serverSignature;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const committedRef = useRef<NormalizedSettings>(normalizedServer);
  committedRef.current = normalizedServer;

  const {
    schedule: scheduleSettingsSave,
    flush: flushSettingsSave,
    status: saveStatus,
    errorMessage: saveError,
  } = useAutoSave<NormalizedSettings>({
    save: async (payload) => {
      const res = await saveGlobalSettings(payload);
      if (!res || res.success === false) {
        throw new Error(res?.error || "后端未确认保存结果");
      }
      const persisted = normalizeSettings(res.settings ?? payload);
      committedRef.current = persisted;
      draftRef.current = persisted;
      setDraft(persisted);
      setMaxLogLinesText(String(persisted.max_log_lines));
      setSettings(persisted);
      logStore.setMaxLogLines(persisted.max_log_lines);
      updateOpticalSync({
        uiDensity: persisted.ui_density,
        terminalFontSize: persisted.terminal_font_size,
      });

      await Promise.all([
        configStore.refreshConfig().catch(() => null),
        onRefreshTrayStatus().catch(() => undefined),
      ]);

      const autostartSync = res.autostart_sync;
      if (autostartSync && !autostartSync.success) {
        const message =
          autostartSync.error ||
          autostartSync.message ||
          "Windows 计划任务注册未成功";
        setAutostartWarning(message);
        toast.push({
          tone: "warning",
          title: "设置已保存，但开机自启动同步失败",
          description: message,
        });
      } else {
        setAutostartWarning(null);
      }
    },
    debounceMs: 450,
    validate: (payload) =>
      payload.max_log_lines < 1 ? "最大日志行数至少为 1" : null,
    onRollback: () => {
      const committed = committedRef.current;
      draftRef.current = committed;
      setDraft(committed);
      setMaxLogLinesText(String(committed.max_log_lines));
      applyDisplayPreferencesToDom(
        committed.ui_density,
        committed.terminal_font_size
      );
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "保存通用设置失败",
        description: describeError(err, "无法保存全局设置"),
      });
    },
  });

  // Follow external config refreshes only when user has no unsaved local edits.
  useEffect(() => {
    if (dirtyRef.current) return;
    draftRef.current = normalizedServer;
    setDraft(normalizedServer);
    setMaxLogLinesText(String(normalizedServer.max_log_lines));
  }, [normalizedServer, serverSignature]);

  // Live preview of density & terminal font size while editing.
  useEffect(() => {
    applyDisplayPreferencesToDom(draft.ui_density, draft.terminal_font_size);
  }, [draft.ui_density, draft.terminal_font_size]);

  // Clean up any unsaved live preview state on unmount by restoring committed settings.
  useEffect(() => {
    return () => {
      const committed = committedRef.current;
      applyDisplayPreferencesToDom(
        committed.ui_density,
        committed.terminal_font_size
      );
    };
  }, []);

  const patchDraft = useCallback(
    (patch: Partial<GlobalPresetSettings>, immediate = false) => {
      const next = { ...draftRef.current, ...patch };
      draftRef.current = next;
      setDraft(next);
      if (immediate) {
        void flushSettingsSave(next);
      } else {
        scheduleSettingsSave(next);
      }
    },
    [flushSettingsSave, scheduleSettingsSave]
  );

  const handleMaxLogLinesChange = useCallback(
    (raw: string) => {
      setMaxLogLinesText(raw);
      if (raw.trim() === "") return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      patchDraft({ max_log_lines: Math.max(1, Math.round(parsed)) });
    },
    [patchDraft]
  );

  const handleMaxLogLinesBlur = useCallback(() => {
    if (maxLogLinesText.trim() === "" || !Number.isFinite(Number(maxLogLinesText))) {
      setMaxLogLinesText(String(draft.max_log_lines));
    }
  }, [draft.max_log_lines, maxLogLinesText]);

  const handleBrowseDir = useCallback(async () => {
    if (pickingDir) return;
    setPickingDir(true);
    try {
      const res = await pickDialogPath({
        mode: "folder",
        initial_dir: draft.default_emulator_dir || undefined,
        title: "选择默认模拟器目录",
      });
      if (res?.success && res.path) {
        patchDraft({ default_emulator_dir: res.path }, true);
      } else if (res?.error) {
        toast.push({
          tone: "error",
          title: "选择目录失败",
          description: res.error,
        });
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: "选择目录失败",
        description: describeError(error, "无法打开目录选择对话框"),
      });
    } finally {
      setPickingDir(false);
    }
  }, [draft.default_emulator_dir, patchDraft, pickingDir, toast]);

  const maxLogId = `${baseId}-max-logs`;
  const emuDirId = `${baseId}-emu-dir`;
  const ghProxyId = `${baseId}-gh-proxy`;
  const httpProxyId = `${baseId}-http-proxy`;

  return (
    <div data-testid="preferences-section">
      <SectionGroup
        index="02"
        title="常规与系统托盘"
        divider
        bodyClassName="space-y-3"
      >
        {trayError ? (
          <p className="flex items-center gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 text-xs text-status-warning">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {trayError}
          </p>
        ) : null}

        {/* Tray & Boot Autostart */}
        <SectionGroup surface="surface-1" title="托盘与开机自启">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
              <Monitor className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              关闭窗口行为
            </p>
            <OpticalSelect<CloseToTrayBehavior>
              options={CLOSE_BEHAVIOR_OPTIONS}
              value={draft.close_to_tray_behavior}
              onChange={(value) =>
                patchDraft({ close_to_tray_behavior: value }, true)
              }
              ariaLabel="关闭窗口行为"
              size="md"
              minMenuWidth={200}
            />
          </div>

          <div className="divide-y divide-divider">
            <SwitchRow
              label="启动时自动隐藏至托盘"
              checked={draft.start_minimized_to_tray}
              onChange={(next) =>
                patchDraft({ start_minimized_to_tray: next }, true)
              }
            />
            <SwitchRow
              label="定时任务静默后台唤醒"
              checked={draft.silent_schedule_wakeup}
              onChange={(next) =>
                patchDraft({ silent_schedule_wakeup: next }, true)
              }
            />
            <SwitchRow
              label="允许系统托盘气泡通知"
              checked={draft.tray_notifications_enabled}
              onChange={(next) =>
                patchDraft({ tray_notifications_enabled: next }, true)
              }
            />
            <SwitchRow
              label="开机自启动 GAB (计划任务)"
              checked={draft.auto_start_on_boot}
              onChange={(next) => patchDraft({ auto_start_on_boot: next }, true)}
            />
          </div>
        </SectionGroup>

        {/* Execution & Logging Preferences */}
        <SectionGroup surface="surface-1" title="执行与日志偏好">
          <div className="divide-y divide-divider">
            <div className="flex flex-wrap items-center justify-between gap-3 py-2">
              <p className="text-xs font-medium text-ink-primary">界面排版密度</p>
              <GabTabs
                items={UI_DENSITY_TAB_ITEMS}
                value={
                  normalizeUiDensity(draft.ui_density) === "compact"
                    ? "compact"
                    : "comfortable"
                }
                onChange={(id) =>
                  patchDraft({ ui_density: id as UiDensityChoice }, true)
                }
                variant="segmented"
                size="sm"
                ariaLabel="界面排版密度"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 py-2">
              <p className="text-xs font-medium text-ink-primary">终端字号</p>
              <OpticalSelect<string>
                options={TERMINAL_FONT_SIZE_OPTIONS}
                value={String(clampTerminalFontSize(draft.terminal_font_size))}
                onChange={(value) =>
                  patchDraft({ terminal_font_size: Number(value) }, true)
                }
                ariaLabel="终端字号"
                size="md"
                minMenuWidth={110}
              />
            </div>

            <SwitchRow
              label="启动时检查更新"
              checked={draft.check_updates_on_startup}
              onChange={(next) =>
                patchDraft({ check_updates_on_startup: next }, true)
              }
            />
            <SwitchRow
              label="运行前自动清空日志"
              checked={draft.auto_clear_logs_on_run}
              onChange={(next) =>
                patchDraft({ auto_clear_logs_on_run: next }, true)
              }
            />
            <SwitchRow
              label="运行时自动最小化"
              checked={draft.auto_minimize_on_run}
              onChange={(next) =>
                patchDraft({ auto_minimize_on_run: next }, true)
              }
            />
            <SwitchRow
              label="删除前二次确认"
              checked={draft.confirm_before_delete}
              onChange={(next) =>
                patchDraft({ confirm_before_delete: next }, true)
              }
            />
            <SwitchRow
              label="终端日志自动滚动"
              checked={draft.auto_scroll_terminal}
              onChange={(next) =>
                patchDraft({ auto_scroll_terminal: next }, true)
              }
            />

            <div className="flex items-center justify-between gap-3 py-2">
              <label
                htmlFor={maxLogId}
                className="min-w-0 flex-1 text-xs font-medium text-ink-primary"
              >
                最大日志行数
              </label>
              <OpticalInput
                id={maxLogId}
                type="number"
                inputMode="numeric"
                surface="z2"
                min={1}
                step={1}
                value={maxLogLinesText}
                onChange={(event) => handleMaxLogLinesChange(event.target.value)}
                onBlur={handleMaxLogLinesBlur}
                wrapperClassName="w-28 shrink-0"
                className="optical-tabular text-right font-mono text-xs"
              />
            </div>
          </div>
        </SectionGroup>

        {/* Default Emulator Directory */}
        <SectionGroup surface="surface-1">
          <Field label="默认模拟器目录" htmlFor={emuDirId}>
            <div className="flex flex-wrap items-center gap-2">
              <OpticalInput
                id={emuDirId}
                type="text"
                surface="z2"
                value={draft.default_emulator_dir}
                spellCheck={false}
                placeholder="例如：D:\Emulators\MuMu"
                onChange={(event) =>
                  patchDraft({ default_emulator_dir: event.target.value })
                }
                wrapperClassName="min-w-[200px] max-w-lg flex-1"
                className="font-mono text-xs"
              />
              <GabButton
                size="md"
                variant="secondary"
                onClick={() => void handleBrowseDir()}
                disabled={pickingDir}
              >
                {pickingDir ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                浏览目录
              </GabButton>
            </div>
          </Field>
        </SectionGroup>

        {/* Network & Proxy */}
        <SectionGroup surface="surface-1" title="网络加速与代理">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="GitHub 加速前缀" htmlFor={ghProxyId}>
              <OpticalInput
                id={ghProxyId}
                type="text"
                surface="z2"
                value={draft.github_proxy_prefix}
                spellCheck={false}
                placeholder="https://gh-proxy.com/"
                onChange={(event) =>
                  patchDraft({ github_proxy_prefix: event.target.value })
                }
                className="font-mono text-xs"
              />
            </Field>

            <Field label="HTTP 代理" htmlFor={httpProxyId}>
              <OpticalInput
                id={httpProxyId}
                type="text"
                surface="z2"
                value={draft.http_proxy}
                spellCheck={false}
                placeholder="http://127.0.0.1:7890"
                onChange={(event) =>
                  patchDraft({ http_proxy: event.target.value })
                }
                className="font-mono text-xs"
              />
            </Field>
          </div>
        </SectionGroup>

        {autostartWarning ? (
          <p
            className="flex items-start gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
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

        {saveStatus === "saving" || saveStatus === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <AutoSaveStatusIndicator
              status={saveStatus}
              errorMessage={saveError}
            />
          </div>
        ) : null}
      </SectionGroup>
    </div>
  );
}

export default PreferencesSection;
