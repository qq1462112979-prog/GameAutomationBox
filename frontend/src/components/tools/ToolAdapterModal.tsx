import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { FolderOpen, Search, X } from "lucide-react";
import {
  ApiError,
  getAdapters,
  inspectToolDir,
  pickDialogPath,
  saveTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ExecutionModeOverride,
  ToolConfig,
  ToolInspectResponse,
  ToolUpdateConfig,
} from "../../api/types.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

export interface ToolAdapterModalProps {
  open: boolean;
  tool: ToolConfig | null;
  onApplied?: (updatedTool: ToolConfig) => void;
  onClose: () => void;
}

interface PreviewRow {
  label: string;
  value: string;
  mono?: boolean;
}

const EXECUTION_MODE_OPTIONS: readonly OpticalSegmentedOption<ExecutionModeOverride>[] =
  [
    { value: "", label: "跟随适配器默认" },
    { value: "cli", label: "CLI" },
    { value: "config_driven", label: "配置驱动" },
    { value: "gui_observe", label: "GUI 观测" },
  ];

const AUTO_ADAPTER_LABEL = "自动探测 (generic)";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

function normalizeUpdateMethod(
  value: string | undefined
): ToolUpdateConfig["method"] | undefined {
  if (value === "github_release" || value === "builtin" || value === "git_pull") {
    return value;
  }
  return undefined;
}

function inspectSignature(rootDir: string, adapterId: string): string {
  return `${rootDir.trim()}::${adapterId.trim()}`;
}

function buildPreviewRows(result: ToolInspectResponse): PreviewRow[] {
  const rows: PreviewRow[] = [];
  const add = (label: string, value: string | undefined | null, mono = false) => {
    const text = (value ?? "").trim();
    if (!text) return;
    rows.push(mono ? { label, value: text, mono: true } : { label, value: text });
  };

  if (result.adapter_id) {
    const namePart = result.adapter_name ? `${result.adapter_name} ` : "";
    add("匹配适配器", `${namePart}(${result.adapter_id})`, true);
  }
  add("执行模式", result.execution_mode);
  add("脚本名称", result.name);
  add("解析根目录", result.resolved_root_dir, true);
  if (typeof result.is_portable === "boolean") {
    add("便携路径", result.is_portable ? "是" : "否");
  }
  add("命令行程序", result.cli_exec_path, true);
  add("默认参数", result.cli_args, true);
  add("GUI 程序", result.gui_exec_path, true);
  add("GUI 参数", result.gui_args, true);
  add("WebUI 地址", result.web_ui_url, true);
  add("接管方式", result.takeover_mode);
  add("外部日志", result.external_log_path, true);
  add("更新仓库", result.github_repo, true);
  add("更新方式", result.update_method);
  add("当前版本", result.current_version, true);
  if (typeof result.require_admin === "boolean") {
    add("需要管理员", result.require_admin ? "是" : "否");
  }
  if (result.detected_features && result.detected_features.length > 0) {
    add("探测特性", result.detected_features.join(" · "));
  }
  if (result.cli_presets && result.cli_presets.length > 0) {
    add("命令行预设", `${result.cli_presets.length} 项`);
  }
  if (result.default_watchdog) {
    add("默认看门狗", result.default_watchdog.enabled ? "已启用" : "已提供配置");
  }
  return rows;
}

interface MergeArgs {
  tool: ToolConfig;
  rootDir: string;
  adapterId: string;
  executionModeOverride: ExecutionModeOverride;
  inspection: ToolInspectResponse | null;
  autoFill: boolean;
}

function buildMergedTool({
  tool,
  rootDir,
  adapterId,
  executionModeOverride,
  inspection,
  autoFill,
}: MergeArgs): ToolConfig {
  const next: ToolConfig = { ...tool };
  const trimmedRoot = rootDir.trim();
  const trimmedAdapter = adapterId.trim();
  const usableInspection =
    autoFill && inspection && inspection.valid ? inspection : null;

  next.root_dir = trimmedRoot;
  next.adapter_id = trimmedAdapter || usableInspection?.adapter_id || "";
  next.execution_mode_override = executionModeOverride;

  if (usableInspection) {
    if (usableInspection.cli_exec_path) {
      next.cli_exec_path = usableInspection.cli_exec_path;
    }
    if (usableInspection.cli_args) next.cli_args = usableInspection.cli_args;
    if (usableInspection.gui_exec_path) {
      next.gui_exec_path = usableInspection.gui_exec_path;
    }
    if (usableInspection.gui_args) next.gui_args = usableInspection.gui_args;
    if (usableInspection.web_ui_url) {
      next.web_ui_url = usableInspection.web_ui_url;
    }
    if (usableInspection.external_log_path) {
      next.external_log_path = usableInspection.external_log_path;
    }
    if (typeof usableInspection.require_admin === "boolean") {
      next.require_admin = usableInspection.require_admin;
    }
    if (usableInspection.cli_presets && usableInspection.cli_presets.length > 0) {
      next.cli_presets = usableInspection.cli_presets;
    }
    if (usableInspection.default_watchdog) {
      next.watchdog = {
        ...(tool.watchdog ?? {}),
        ...usableInspection.default_watchdog,
      };
    }

    const update: Partial<ToolUpdateConfig> = { ...(tool.update ?? {}) };
    if (usableInspection.github_repo) {
      update.github_repo = usableInspection.github_repo;
    }
    const method = normalizeUpdateMethod(usableInspection.update_method);
    if (method) update.method = method;
    if (usableInspection.current_version) {
      update.current_version = usableInspection.current_version;
    }
    if (Object.keys(update).length > 0) {
      next.update = update;
    }
  }

  return next;
}

/**
 * Adapter binding & directory auto-inspect modal for a `ToolConfig` card.
 * Rendered as a body portal sibling pair: `.optical-backdrop.optical-backdrop-frosted`
 * (Z3.5) + `.optical-dialog-layer` with a borderless solid `bg-surface-2` surface.
 */
export function ToolAdapterModal({
  open,
  tool,
  onApplied,
  onClose,
}: ToolAdapterModalProps) {
  const titleId = useId();
  const rootDirId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const { refreshState } = useGabStore();
  const toast = useGabToast();

  const [adapters, setAdapters] = useState<AdapterSummaryItem[]>([]);
  const [adaptersLoading, setAdaptersLoading] = useState(false);
  const [adapterLoadError, setAdapterLoadError] = useState<string | null>(null);

  const [rootDir, setRootDir] = useState("");
  const [adapterId, setAdapterId] = useState("");
  const [executionModeOverride, setExecutionModeOverride] =
    useState<ExecutionModeOverride>("");

  const [inspectResult, setInspectResult] = useState<ToolInspectResponse | null>(
    null
  );
  const [inspectSig, setInspectSig] = useState("");
  const [autoFill, setAutoFill] = useState(true);

  const [probing, setProbing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form state whenever the modal opens for a card.
  useEffect(() => {
    if (!open) return;
    setRootDir(tool?.root_dir ?? "");
    setAdapterId(tool?.adapter_id ?? "");
    setExecutionModeOverride(tool?.execution_mode_override ?? "");
    setInspectResult(null);
    setInspectSig("");
    setAutoFill(true);
    setProbing(false);
    setBusy(false);
    setError(null);
  }, [open, tool]);

  // Load adapter registry when opened.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setAdaptersLoading(true);
    setAdapterLoadError(null);
    getAdapters()
      .then((response) => {
        if (cancelled) return;
        if (response.success) {
          setAdapters(response.adapters ?? []);
        } else {
          setAdapterLoadError("适配器列表加载失败");
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAdapterLoadError(errorMessage(err, "适配器列表加载失败"));
      })
      .finally(() => {
        if (!cancelled) setAdaptersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onClose]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const adapterOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: "", label: AUTO_ADAPTER_LABEL },
    ];
    for (const adapter of adapters) {
      const name = adapter.name?.trim() || adapter.adapter_id;
      const description = adapter.description?.trim();
      const label = description
        ? `${name} · ${adapter.adapter_id} · ${description}`
        : `${name} · ${adapter.adapter_id}`;
      options.push({ value: adapter.adapter_id, label });
    }
    if (
      adapterId &&
      !options.some((option) => option.value === adapterId)
    ) {
      options.push({
        value: adapterId,
        label: `未知适配器 · ${adapterId}`,
      });
    }
    return options;
  }, [adapters, adapterId]);

  const selectedAdapter = useMemo(
    () => adapters.find((adapter) => adapter.adapter_id === adapterId) ?? null,
    [adapters, adapterId]
  );

  const previewRows = useMemo<PreviewRow[]>(
    () => (inspectResult ? buildPreviewRows(inspectResult) : []),
    [inspectResult]
  );

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleBrowse = async () => {
    if (busy || probing) return;
    setError(null);
    try {
      const response = await pickDialogPath({
        mode: "folder",
        initial_dir: rootDir,
        title: "选择脚本工具根目录",
      });
      if (response.success && response.path) {
        setRootDir(response.path);
      } else if (response.error) {
        setError(response.error);
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "选择目录失败"));
    }
  };

  const handleProbe = async () => {
    if (busy || probing) return;
    const trimmedRoot = rootDir.trim();
    if (!trimmedRoot) {
      setError("请先填写或选择脚本根目录");
      return;
    }
    setProbing(true);
    setError(null);
    try {
      const response = await inspectToolDir(
        trimmedRoot,
        adapterId.trim() || undefined
      );
      setInspectResult(response);
      setInspectSig(inspectSignature(rootDir, adapterId));
      setAutoFill(response.valid);
      if (!response.valid) {
        setError(response.error || "目录探测未通过校验");
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "目录探测失败"));
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tool || busy) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedRoot = rootDir.trim();
      const trimmedAdapter = adapterId.trim();
      const sig = inspectSignature(rootDir, adapterId);

      let finalInspection = inspectResult;
      if (trimmedRoot && (!inspectResult || inspectSig !== sig)) {
        try {
          const response = await inspectToolDir(
            trimmedRoot,
            trimmedAdapter || undefined
          );
          finalInspection = response;
          setInspectResult(response);
          setInspectSig(sig);
          if (response.valid && !inspectResult) setAutoFill(true);
        } catch {
          // Inspection is advisory on apply; preserve the user's explicit fields.
        }
      }

      const mergedTool = buildMergedTool({
        tool,
        rootDir,
        adapterId,
        executionModeOverride,
        inspection: finalInspection,
        autoFill,
      });

      const response = await saveTool(mergedTool);
      if (!response.success) {
        setError(response.error || "保存适配器配置失败");
        return;
      }

      const savedTool = response.tool ?? mergedTool;
      await refreshState();
      toast({
        type: "success",
        title: "适配器已应用",
        description: savedTool.name || savedTool.id || "脚本卡片已更新",
      });
      onApplied?.(savedTool);
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err, "保存适配器配置失败"));
    } finally {
      setBusy(false);
    }
  };

  const submitDisabled = busy || !tool;

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted"
        data-open="true"
        aria-hidden="true"
        onClick={handleClose}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="optical-dialog flex max-h-[calc(88dvh-1rem)] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl bg-surface-2 shadow-2xl outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-busy={busy || undefined}
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider bg-surface-2 px-5 py-4">
              <div className="min-w-0">
                <p className="gab-eyebrow">ADAPTER BINDING · 适配器绑定</p>
                <h2
                  id={titleId}
                  className="mt-1 text-base font-medium text-ink-primary"
                >
                  适配器绑定与目录探测
                </h2>
                <p className="mt-1 truncate text-xs leading-5 text-ink-muted">
                  {tool
                    ? `当前卡片：${tool.name || tool.id}`
                    : "未选择脚本卡片"}
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                aria-label="关闭弹窗"
                title="关闭"
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {!tool ? (
                <p className="rounded-opt-md bg-surface-1 px-3 py-2.5 text-xs text-status-warning">
                  请先选择一张脚本卡片，再绑定适配器并探测目录。
                </p>
              ) : null}

              <div>
                <label htmlFor={rootDirId} className="gab-eyebrow">
                  脚本根目录 (root_dir)
                </label>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <div className="optical-prism prism-focus-within min-w-[220px] flex-1 rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                    <input
                      id={rootDirId}
                      type="text"
                      value={rootDir}
                      onChange={(event) => {
                        setRootDir(event.target.value);
                        if (error) setError(null);
                      }}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="例如 tools/MyTool 或绝对目录路径"
                      className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-subtle disabled:opacity-60"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleBrowse()}
                    disabled={busy || probing}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    浏览目录
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleProbe()}
                    disabled={busy || probing || !rootDir.trim()}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    {probing ? "探测中…" : "探测目录"}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  相对路径会基于 GAB 便携目录或当前工作目录解析；留空可继续手动填写各路径。
                </p>
              </div>

              <div>
                <span className="gab-eyebrow">适配器绑定 (adapter_id)</span>
                <OpticalSelect
                  options={adapterOptions}
                  value={adapterId}
                  onChange={(nextAdapterId) => {
                    setAdapterId(nextAdapterId);
                    if (error) setError(null);
                  }}
                  ariaLabel="选择适配器"
                  placeholder={adaptersLoading ? "加载适配器中…" : AUTO_ADAPTER_LABEL}
                  disabled={busy || adaptersLoading}
                  size="md"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
                {selectedAdapter?.description ? (
                  <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                    {selectedAdapter.description}
                  </p>
                ) : null}
                {adapterLoadError ? (
                  <p
                    className="mt-1.5 text-[11px] leading-4 text-status-warning"
                    role="alert"
                  >
                    {adapterLoadError}
                  </p>
                ) : null}
              </div>

              <div>
                <span className="gab-eyebrow">
                  单卡执行模式覆盖 (execution_mode_override)
                </span>
                <div className="mt-1.5">
                  <OpticalSegmentedControl<ExecutionModeOverride>
                    options={EXECUTION_MODE_OPTIONS}
                    value={executionModeOverride}
                    onChange={setExecutionModeOverride}
                    ariaLabel="单卡执行模式覆盖"
                  />
                </div>
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  仅覆盖当前脚本卡片的执行方式，不会修改适配器本身的默认模式。
                </p>
              </div>

              <div>
                <span className="gab-eyebrow">探测回填预览区</span>
                <div className="mt-1.5 rounded-opt-md bg-surface-1 p-3">
                  {!inspectResult ? (
                    <p className="text-[11px] leading-4 text-ink-muted">
                      点击「探测目录」后，将在此处显示自动探测到的适配器、可执行路径、默认参数与更新源。
                    </p>
                  ) : !inspectResult.valid ? (
                    <div role="alert">
                      <p className="text-xs font-medium text-ink-primary">
                        目录探测未通过
                      </p>
                      <p className="mt-1 break-words text-[11px] leading-4 text-status-warning">
                        {inspectResult.error || "未能识别有效的脚本工具目录"}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink-primary">
                          已探测到 {previewRows.length} 项结果
                        </span>
                        {inspectResult.is_portable ? (
                          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                            便携路径
                          </span>
                        ) : null}
                      </div>
                      {previewRows.length > 0 ? (
                        <dl className="mt-2.5 space-y-1.5">
                          {previewRows.map((row) => (
                            <div
                              key={row.label}
                              className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 text-[11px] leading-4"
                            >
                              <dt className="text-ink-muted">{row.label}</dt>
                              <dd
                                className={
                                  row.mono
                                    ? "min-w-0 break-all font-mono text-ink-primary"
                                    : "min-w-0 break-words text-ink-primary"
                                }
                              >
                                {row.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="mt-2 text-[11px] leading-4 text-ink-muted">
                          未探测到可回填字段，仍会保存已绑定的适配器与根目录。
                        </p>
                      )}

                      <div className="mt-3 flex items-start justify-between gap-3 border-t border-divider pt-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-ink-primary">
                            用探测结果自动回填路径、默认参数与更新源
                          </p>
                          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                            仅覆盖探测到的字段，不会改动脚本名称、游戏归属与任务序列覆写。
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={autoFill}
                          aria-label="用探测结果自动回填路径、默认参数与更新源"
                          onClick={() => setAutoFill((value) => !value)}
                          className="optical-switch mt-0.5"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-divider bg-surface-2 px-5 py-3.5">
              <span
                className="min-h-[16px] min-w-0 flex-1 text-[11px] leading-4 text-status-danger"
                role={error ? "alert" : undefined}
              >
                {error ?? ""}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={busy}
                  className="optical-btn-tonal inline-flex h-8 min-w-[72px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitDisabled}
                  className="optical-btn-primary inline-flex h-8 min-w-[96px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? "保存中…" : "保存并应用"}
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

export default ToolAdapterModal;
