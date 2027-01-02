import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  FolderOpen,
  KeyRound,
  Loader2,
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
  InlinePairGrid,
  InlineSettingRow,
  InlineSwitchField,
  SectionGroup,
  describeError,
  type SettingPresetOption,
} from "../ui/FormPrimitives.js";
import { GabButton, OpticalInput } from "../ui/index.js";

type NormalizedSettings = Required<
  Omit<GlobalPresetSettings, "github_token" | "has_github_token" | "clear_github_token">
>;
type UiDensityChoice = "comfortable" | "compact";

export type PreferenceSectionKey = "tray" | "execution" | "paths";

export interface PreferencesSectionProps {
  trayStatus: TrayStatus | null;
  autostartStatus: BootAutostartStatus | null;
  trayError: string | null;
  onRefreshTrayStatus: () => Promise<void>;
  registerSection?: (id: PreferenceSectionKey) => (el: HTMLDivElement | null) => void;
  arrivedSection?: string | null;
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
  adapter_catalog_url: "",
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

const MAX_LOG_LINE_PRESETS: readonly SettingPresetOption[] = [
  { value: 500, label: "500" },
  { value: 1500, label: "1500" },
  { value: 3000, label: "3000" },
  { value: 5000, label: "5000" },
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
    adapter_catalog_url: toText(
      source.adapter_catalog_url,
      DEFAULT_SETTINGS.adapter_catalog_url
    ),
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
  registerSection,
  arrivedSection,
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
  const [tokenInput, setTokenInput] = useState("");
  const [savingToken, setSavingToken] = useState(false);
  const hasGithubToken = Boolean(serverSettings?.has_github_token);
  const [autostartWarning, setAutostartWarning] = useState<string | null>(null);
  const [lastEditedSection, setLastEditedSection] =
    useState<PreferenceSectionKey>("tray");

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
    save: async (payload, ctx) => {
      const res = await saveGlobalSettings(payload);
      if (!res || res.success === false) {
        throw new Error(res?.error || "后端未确认保存结果");
      }
      const persisted = normalizeSettings(res.settings ?? payload);
      setSettings({
        ...persisted,
        has_github_token:
          typeof res.settings?.has_github_token === "boolean"
            ? res.settings.has_github_token
            : Boolean(serverSettings?.has_github_token),
      });
      logStore.setMaxLogLines(persisted.max_log_lines);
      updateOpticalSync({
        uiDensity: persisted.ui_density,
        terminalFontSize: persisted.terminal_font_size,
      });
      if (!ctx.isLatest()) return;
      committedRef.current = persisted;
      draftRef.current = persisted;
      setDraft(persisted);
      setMaxLogLinesText(String(persisted.max_log_lines));

      void onRefreshTrayStatus().catch(() => undefined);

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
      setLastEditedSection("execution");
      setMaxLogLinesText(raw);
      if (raw.trim() === "") return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      patchDraft({ max_log_lines: Math.max(1, Math.round(parsed)) });
    },
    [patchDraft]
  );

  const handleMaxLogLinesPreset = useCallback(
    (presetValue: number) => {
      setLastEditedSection("execution");
      setMaxLogLinesText(String(presetValue));
      patchDraft({ max_log_lines: presetValue }, true);
    },
    [patchDraft]
  );

  const handleMaxLogLinesBlur = useCallback(() => {
    setLastEditedSection("execution");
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
        setLastEditedSection("paths");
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

  const patchSectionDraft = useCallback(
    (
      section: PreferenceSectionKey,
      patch: Partial<NormalizedSettings>,
      immediate?: boolean
    ) => {
      setLastEditedSection(section);
      patchDraft(patch, immediate);
    },
    [patchDraft]
  );

  const renderSectionSaveStatus = (section: PreferenceSectionKey) => (
    <AutoSaveStatusIndicator
      status={lastEditedSection === section ? saveStatus : "idle"}
      errorMessage={lastEditedSection === section ? saveError : null}
    />
  );

  const maxLogId = `${baseId}-max-logs`;
  const emuDirId = `${baseId}-emu-dir`;
  const ghProxyId = `${baseId}-gh-proxy`;
  const httpProxyId = `${baseId}-http-proxy`;

  return (
    <div className="space-y-8" data-testid="preferences-section">
      {/* 02 / Tray & Boot Autostart */}
      <div
        ref={registerSection?.("tray")}
        data-waterfall-section="tray"
        data-arrived={arrivedSection === "tray" ? "true" : undefined}
        className="gab-waterfall-section scroll-mt-2"
      >
        <SectionGroup
          indexed
          title="托盘与开机自启"
          divider
          actions={renderSectionSaveStatus("tray")}
          bodyClassName="space-y-4"
        >
          {trayError ? (
            <p className="flex items-center gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 gab-type-desc text-status-warning">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {trayError}
            </p>
          ) : null}

          <InlinePairGrid density="relaxed">
            <InlineSettingRow
              label="关闭窗口行为"
              control={
                <OpticalSelect<CloseToTrayBehavior>
                  options={CLOSE_BEHAVIOR_OPTIONS}
                  value={draft.close_to_tray_behavior}
                  onChange={(value) =>
                    patchSectionDraft("tray", { close_to_tray_behavior: value }, true)
                  }
                  ariaLabel="关闭窗口行为"
                  size="md"
                  triggerClassName="min-w-[184px]"
                />
              }
            />
            <InlineSwitchField
              label="启动时自动隐藏至托盘"
              checked={draft.start_minimized_to_tray}
              onChange={(next) =>
                patchSectionDraft("tray", { start_minimized_to_tray: next }, true)
              }
            />
            <InlineSwitchField
              label="定时任务静默后台唤醒"
              checked={draft.silent_schedule_wakeup}
              onChange={(next) =>
                patchSectionDraft("tray", { silent_schedule_wakeup: next }, true)
              }
            />
            <InlineSwitchField
              label="允许系统托盘气泡通知"
              checked={draft.tray_notifications_enabled}
              onChange={(next) =>
                patchSectionDraft("tray", { tray_notifications_enabled: next }, true)
              }
            />
            <InlineSwitchField
              label="开机自启动 GAB"
              description="通过计划任务高权限启动"
              checked={draft.auto_start_on_boot}
              onChange={(next) =>
                patchSectionDraft("tray", { auto_start_on_boot: next }, true)
              }
            />
          </InlinePairGrid>

          {autostartWarning ? (
            <p
              className="flex items-start gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 gab-type-desc text-status-warning"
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
        </SectionGroup>
      </div>

      {/* 03 / Execution & Logging Preferences */}
      <div
        ref={registerSection?.("execution")}
        data-waterfall-section="execution"
        data-arrived={arrivedSection === "execution" ? "true" : undefined}
        className="gab-waterfall-section scroll-mt-2"
      >
        <SectionGroup
          indexed
          title="执行与日志偏好"
          divider
          actions={renderSectionSaveStatus("execution")}
          bodyClassName="space-y-4"
        >
          <InlinePairGrid density="relaxed">
            <InlineSwitchField
              label="启动时检查更新"
              checked={draft.check_updates_on_startup}
              onChange={(next) =>
                patchSectionDraft(
                  "execution",
                  { check_updates_on_startup: next },
                  true
                )
              }
            />
            <InlineSwitchField
              label="运行前自动清空日志"
              checked={draft.auto_clear_logs_on_run}
              onChange={(next) =>
                patchSectionDraft(
                  "execution",
                  { auto_clear_logs_on_run: next },
                  true
                )
              }
            />
            <InlineSwitchField
              label="运行时自动最小化"
              checked={draft.auto_minimize_on_run}
              onChange={(next) =>
                patchSectionDraft("execution", { auto_minimize_on_run: next }, true)
              }
            />
            <InlineSwitchField
              label="删除前二次确认"
              checked={draft.confirm_before_delete}
              onChange={(next) =>
                patchSectionDraft("execution", { confirm_before_delete: next }, true)
              }
            />
            <InlineSwitchField
              label="终端日志自动滚动"
              checked={draft.auto_scroll_terminal}
              onChange={(next) =>
                patchSectionDraft("execution", { auto_scroll_terminal: next }, true)
              }
            />
            <InlineSettingRow
              label="终端字号"
              control={
                <OpticalSelect<string>
                  options={TERMINAL_FONT_SIZE_OPTIONS}
                  value={String(clampTerminalFontSize(draft.terminal_font_size))}
                  onChange={(value) =>
                    patchSectionDraft(
                      "execution",
                      { terminal_font_size: Number(value) },
                      true
                    )
                  }
                  ariaLabel="终端字号"
                  size="md"
                  triggerClassName="min-w-[110px]"
                />
              }
            />

            <InlineSettingRow
              label="最大日志行数"
              htmlFor={maxLogId}
              className="md:col-span-2"
              control={
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <div className="flex items-center gap-1">
                    {MAX_LOG_LINE_PRESETS.map((preset) => {
                      const active = draft.max_log_lines === preset.value;
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => handleMaxLogLinesPreset(preset.value)}
                          className={[
                            "h-7 rounded-full px-2.5 gab-type-code transition-colors cursor-pointer",
                            active
                              ? "bg-surface-3 font-medium text-ink-primary"
                              : "text-ink-muted hover:bg-surface-2 hover:text-ink-secondary",
                          ].join(" ")}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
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
                    wrapperClassName="w-24 shrink-0"
                    className="optical-tabular text-right font-mono text-xs"
                  />
                  <span className="gab-type-meta shrink-0">行</span>
                </div>
              }
            />
          </InlinePairGrid>
        </SectionGroup>
      </div>

      {/* 04 / Paths & Network Proxy */}
      <div
        ref={registerSection?.("paths")}
        data-waterfall-section="paths"
        data-arrived={arrivedSection === "paths" ? "true" : undefined}
        className="gab-waterfall-section scroll-mt-2"
      >
        <SectionGroup
          indexed
          title="路径与网络代理"
          divider
          actions={renderSectionSaveStatus("paths")}
          bodyClassName="space-y-4"
        >
          <InlinePairGrid density="relaxed">
            <Field
              label="默认模拟器目录"
              htmlFor={emuDirId}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
              className="md:col-span-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <OpticalInput
                  id={emuDirId}
                  type="text"
                  surface="z2"
                  value={draft.default_emulator_dir}
                  spellCheck={false}
                  placeholder="例如：D:\Emulators\MuMu"
                  onChange={(event) =>
                    patchSectionDraft("paths", {
                      default_emulator_dir: event.target.value,
                    })
                  }
                  wrapperClassName="min-w-0 flex-1"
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
                  浏览
                </GabButton>
              </div>
            </Field>

            <Field
              label="GitHub 加速前缀"
              htmlFor={ghProxyId}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
            >
              <OpticalInput
                id={ghProxyId}
                type="text"
                surface="z2"
                value={draft.github_proxy_prefix}
                spellCheck={false}
                placeholder="https://gh-proxy.com/"
                onChange={(event) =>
                  patchSectionDraft("paths", {
                    github_proxy_prefix: event.target.value,
                  })
                }
                className="font-mono text-xs"
              />
            </Field>

            <Field
              label="HTTP 代理"
              htmlFor={httpProxyId}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
            >
              <OpticalInput
                id={httpProxyId}
                type="text"
                surface="z2"
                value={draft.http_proxy}
                spellCheck={false}
                placeholder="http://127.0.0.1:7890"
                onChange={(event) =>
                  patchSectionDraft("paths", { http_proxy: event.target.value })
                }
                className="font-mono text-xs"
              />
            </Field>

            <Field
              label="适配器目录源"
              htmlFor={`${baseId}-catalog-url`}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
              className="md:col-span-2"
            >
              <OpticalInput
                id={`${baseId}-catalog-url`}
                type="text"
                surface="z2"
                value={draft.adapter_catalog_url}
                spellCheck={false}
                placeholder="留空使用官方默认（GameAutomationBox-Adapters）"
                onChange={(event) =>
                  patchSectionDraft("paths", {
                    adapter_catalog_url: event.target.value,
                  })
                }
                className="font-mono text-xs"
              />
            </Field>

            <Field
              label="GitHub 令牌"
              htmlFor={`${baseId}-github-token`}
              layout="inline"
              labelClassName="sm:w-28 whitespace-nowrap"
              className="md:col-span-2"
            >
              <div className="space-y-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <OpticalInput
                    id={`${baseId}-github-token`}
                    type="password"
                    surface="z2"
                    value={tokenInput}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={
                      hasGithubToken
                        ? "已配置只读令牌（输入新令牌可覆盖）"
                        : "可选：填写只读 PAT 提升公开 API 限额至 5000 次/小时"
                    }
                    onChange={(event) => setTokenInput(event.target.value)}
                    wrapperClassName="min-w-0 flex-1"
                    className="font-mono text-xs"
                  />
                  <GabButton
                    size="md"
                    variant="secondary"
                    disabled={savingToken || !tokenInput.trim()}
                    onClick={() => {
                      const trimmed = tokenInput.trim();
                      if (!trimmed) return;
                      setSavingToken(true);
                      void saveGlobalSettings({
                        ...draftRef.current,
                        github_token: trimmed,
                      })
                        .then((res) => {
                          if (!res?.success) {
                            throw new Error(res?.error || "保存 GitHub 令牌失败");
                          }
                          const persisted = normalizeSettings(
                            res.settings ?? draftRef.current
                          );
                          setSettings({
                            ...persisted,
                            has_github_token: Boolean(res.settings?.has_github_token ?? true),
                          });
                          setTokenInput("");
                          toast.push({
                            tone: "success",
                            title: "已保存 GitHub 访问令牌",
                            description: "令牌仅保存在本机配置中，接口返回时已自动脱敏。",
                          });
                        })
                        .catch((err: unknown) => {
                          toast.push({
                            tone: "error",
                            title: "保存令牌失败",
                            description: describeError(err, "无法保存 GitHub 令牌"),
                          });
                        })
                        .finally(() => setSavingToken(false));
                    }}
                  >
                    {savingToken ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    保存
                  </GabButton>
                  {hasGithubToken ? (
                    <GabButton
                      size="md"
                      variant="ghost"
                      disabled={savingToken}
                      onClick={() => {
                        setSavingToken(true);
                        void saveGlobalSettings({
                          ...draftRef.current,
                          clear_github_token: true,
                        })
                          .then((res) => {
                            if (!res?.success) {
                              throw new Error(res?.error || "清除令牌失败");
                            }
                            const persisted = normalizeSettings(
                              res.settings ?? draftRef.current
                            );
                            setSettings({
                              ...persisted,
                              has_github_token: false,
                            });
                            setTokenInput("");
                            toast.push({
                              tone: "info",
                              title: "已清除 GitHub 访问令牌",
                            });
                          })
                          .catch((err: unknown) => {
                            toast.push({
                              tone: "error",
                              title: "清除令牌失败",
                              description: describeError(err, "无法清除 GitHub 令牌"),
                            });
                          })
                          .finally(() => setSavingToken(false));
                      }}
                    >
                      清除
                    </GabButton>
                  ) : null}
                </div>
                <p className="gab-type-desc">
                  {hasGithubToken
                    ? "当前已启用本机只读 GitHub 令牌（脱敏保护，不会明文回传前端）。"
                    : "未配置时也可正常使用：撞到 60 次/小时匿名限流后会自动切换网页回退通道。"}
                </p>
              </div>
            </Field>
          </InlinePairGrid>
        </SectionGroup>
      </div>
    </div>
  );
}

export default PreferencesSection;
