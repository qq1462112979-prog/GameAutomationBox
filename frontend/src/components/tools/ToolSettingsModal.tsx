import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { RefreshCw, Search, X } from "lucide-react";
import {
  checkManagedToolUpdate,
  executeManagedToolUpdate,
  getToolUpdateProgress as fetchToolUpdateProgress,
  inspectToolDir as inspectToolDirectory,
  saveManagedTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ManagedToolSavePayload,
  ToolConfig,
  ToolUpdateConfig,
  ToolUpdateProgressResponse,
  UpdateMethod,
} from "../../api/types.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalScrollArea,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  UPDATE_METHOD_OPTIONS,
  createDefaultToolUpdate,
} from "./toolsConstants.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ToolSettingsModalProps {
  open: boolean;
  representativeTool: ToolConfig | null;
  siblingCount: number;
  adapters: AdapterSummary[];
  onClose: () => void;
  onSaved?: () => void;
}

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

const INPUT_CLASS =
  "optical-input h-8 w-full min-w-0 rounded-opt-md bg-surface-3 px-2.5 text-[13px] text-ink-primary disabled:cursor-not-allowed disabled:text-ink-muted";
const INPUT_MONO_CLASS = `${INPUT_CLASS} font-mono`;
const FIELD_LABEL_CLASS = "block text-xs font-medium text-ink-secondary";

const MODAL_BTN_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed";
const MODAL_PILL_CLASS =
  "inline-flex h-5 shrink-0 items-center rounded-opt-sm px-1.5 font-mono text-[11px] font-medium optical-tabular";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function normalizeUpdateMethod(
  value: string | undefined
): UpdateMethod | undefined {
  if (value === "github_release" || value === "builtin" || value === "git_pull") {
    return value;
  }
  return undefined;
}

function formatVersionLabel(raw?: string | null): string {
  const text = (raw ?? "").trim();
  if (!text || text === "未知" || text === "未检测") return "";
  if (/^v\d/i.test(text)) return text;
  if (text.toLowerCase().startsWith("git@")) return text;
  return `v${text}`;
}

function mergeUpdateConfig(
  raw: Partial<ToolUpdateConfig> | null | undefined
): ToolUpdateConfig {
  const defaults = createDefaultToolUpdate();
  const source = raw ?? {};
  return {
    ...defaults,
    ...source,
    method: normalizeUpdateMethod(source.method) ?? defaults.method,
    github_repo: source.github_repo ?? defaults.github_repo,
    builtin_updater_cmd: source.builtin_updater_cmd ?? defaults.builtin_updater_cmd,
    branch: source.branch ?? defaults.branch,
    current_version: source.current_version ?? defaults.current_version,
    latest_version: source.latest_version ?? defaults.latest_version,
    last_check_time: source.last_check_time ?? defaults.last_check_time,
  };
}

/**
 * Tool-level shared settings modal (Tool layer fact source).
 * Rendered as a body portal sibling pair: frosted Z3.5 backdrop +
 * `.optical-dialog-layer` wrapping a borderless `bg-surface-2` surface.
 */
export function ToolSettingsModal({
  open,
  representativeTool,
  siblingCount,
  adapters,
  onClose,
  onSaved,
}: ToolSettingsModalProps) {
  const titleId = useId();
  const descId = useId();
  const idPrefix = useId();
  const rootDirId = `${idPrefix}-root-dir`;
  const cliExecId = `${idPrefix}-cli-exec`;
  const guiExecId = `${idPrefix}-gui-exec`;
  const webUiId = `${idPrefix}-web-ui`;
  const requireAdminId = `${idPrefix}-require-admin`;
  const githubRepoId = `${idPrefix}-github-repo`;
  const builtinCmdId = `${idPrefix}-builtin-cmd`;
  const branchId = `${idPrefix}-branch`;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const updatePollRef = useRef<number | null>(null);
  const updateSeqRef = useRef(0);
  const inspectSeqRef = useRef(0);

  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const toast = useGabToast();
  const { refreshState } = useGabStore();

  const [adapter, setAdapter] = useState("generic");
  const [rootDir, setRootDir] = useState("");
  const [cliExecPath, setCliExecPath] = useState("");
  const [guiExecPath, setGuiExecPath] = useState("");
  const [webUiUrl, setWebUiUrl] = useState("");
  const [requireAdmin, setRequireAdmin] = useState(false);
  const [updateConfig, setUpdateConfig] = useState<ToolUpdateConfig>(() =>
    createDefaultToolUpdate()
  );

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [progress, setProgress] = useState<ToolUpdateProgressResponse | null>(
    null
  );

  const stopUpdatePolling = useCallback(() => {
    if (updatePollRef.current !== null) {
      window.clearTimeout(updatePollRef.current);
      updatePollRef.current = null;
    }
  }, []);

  const toolId = representativeTool?.id ?? "";

  // Hydrate form state when the modal opens or switches to another tool.
  useEffect(() => {
    if (!open || !representativeTool) return;
    const rawAdapter = (representativeTool.adapter_id ?? "").trim();
    setAdapter(rawAdapter && rawAdapter !== "generic" ? rawAdapter : "generic");
    setRootDir(representativeTool.root_dir ?? "");
    setCliExecPath(representativeTool.cli_exec_path ?? "");
    setGuiExecPath(representativeTool.gui_exec_path ?? "");
    setWebUiUrl(representativeTool.web_ui_url ?? "");
    setRequireAdmin(Boolean(representativeTool.require_admin));
    const mergedUpdate = mergeUpdateConfig(representativeTool.update);
    setUpdateConfig(mergedUpdate);
    const current = formatVersionLabel(mergedUpdate.current_version);
    const latest = formatVersionLabel(mergedUpdate.latest_version);
    setHasUpdate(Boolean(latest && current && latest !== current));
    setError(null);
    setSaving(false);
    setInspecting(false);
    setCheckingUpdate(false);
    setUpdating(false);
    setProgress(null);
    inspectSeqRef.current += 1;
    updateSeqRef.current += 1;
    stopUpdatePolling();
  }, [open, toolId, stopUpdatePolling]);

  // Track mounted state and cancel polling on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectSeqRef.current += 1;
      updateSeqRef.current += 1;
      stopUpdatePolling();
    };
  }, [stopUpdatePolling]);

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

  const adapterOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: "generic", label: "通用适配器 (generic)" },
    ];
    for (const item of adapters ?? []) {
      const id = (item.adapter_id ?? "").trim();
      if (!id || id === "generic") continue;
      const name = (item.name ?? "").trim();
      options.push({
        value: id,
        label: name && name !== id ? `${name} (${id})` : name || id,
      });
    }
    const current = adapter.trim();
    if (current && !options.some((option) => option.value === current)) {
      options.push({ value: current, label: current });
    }
    return options;
  }, [adapters, adapter]);

  const localVersionLabel = formatVersionLabel(updateConfig.current_version);
  const latestVersionLabel = formatVersionLabel(updateConfig.latest_version);
  const progressStatus = (progress?.status ?? "").toLowerCase();
  const progressPercent =
    progress && Number.isFinite(progress.percent)
      ? Math.max(0, Math.min(100, progress.percent))
      : 0;
  const progressIsError =
    UPDATE_FAILURE_STATUSES.has(progressStatus) || Boolean(progress?.error);
  const progressMessage = progress
    ? progress.error ||
      progress.message ||
      UPDATE_STATUS_LABELS[progressStatus] ||
      (updating ? "正在更新…" : "更新任务已结束")
    : "";

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const busy = saving;
  const canOperate = Boolean(representativeTool) && !busy;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleInspectDirectory = async () => {
    if (!representativeTool || inspecting || busy) return;
    const trimmedRoot = rootDir.trim();
    if (!trimmedRoot) {
      setError("请先填写脚本根目录");
      return;
    }
    const seq = ++inspectSeqRef.current;
    setInspecting(true);
    setError(null);
    const explicitAdapter =
      adapter.trim() && adapter.trim() !== "generic" ? adapter.trim() : undefined;
    try {
      const response = await inspectToolDirectory(trimmedRoot, explicitAdapter);
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      if (!response.valid) {
        const message = response.error || "目录探测未通过校验";
        setError(message);
        toast({
          type: "warning",
          title: "目录探测未通过",
          description: message,
        });
        return;
      }
      if (response.adapter_id) {
        const nextAdapter = response.adapter_id.trim();
        setAdapter(nextAdapter && nextAdapter !== "generic" ? nextAdapter : "generic");
      }
      if (response.cli_exec_path) setCliExecPath(response.cli_exec_path);
      if (response.gui_exec_path) setGuiExecPath(response.gui_exec_path);
      if (response.web_ui_url) setWebUiUrl(response.web_ui_url);
      if (typeof response.require_admin === "boolean") {
        setRequireAdmin(response.require_admin);
      }
      const method = normalizeUpdateMethod(response.update_method);
      setUpdateConfig((prev) => ({
        ...prev,
        ...(response.github_repo ? { github_repo: response.github_repo } : {}),
        ...(method ? { method } : {}),
        ...(response.current_version &&
        response.current_version !== "未知" &&
        response.current_version !== "未检测"
          ? { current_version: response.current_version }
          : {}),
      }));
      if (response.current_version) {
        const nextCurrent = formatVersionLabel(response.current_version);
        const nextLatest = formatVersionLabel(updateConfig.latest_version);
        if (nextCurrent && nextLatest && nextCurrent !== nextLatest) {
          setHasUpdate(true);
        } else if (nextCurrent && nextCurrent === nextLatest) {
          setHasUpdate(false);
        }
      }
      toast({
        type: "success",
        title: "目录探测完成",
        description: response.resolved_root_dir || trimmedRoot,
      });
    } catch (err: unknown) {
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      const message = errorMessage(err, "目录探测失败");
      setError(message);
      toast({
        type: "error",
        title: "目录探测失败",
        description: message,
      });
    } finally {
      if (inspectSeqRef.current === seq) setInspecting(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (!representativeTool || checkingUpdate || updating) return;
    setCheckingUpdate(true);
    setError(null);
    try {
      const response = await checkManagedToolUpdate(representativeTool.id);
      if (!mountedRef.current) return;
      if (response.success === false) {
        toast({
          type: "error",
          title: "检查更新失败",
          description: response.error || "无法检查工具更新",
        });
        return;
      }
      const nextCurrent = response.current_version || updateConfig.current_version;
      const nextLatest = response.latest_version || updateConfig.latest_version;
      setUpdateConfig((prev) => ({
        ...prev,
        current_version: nextCurrent || prev.current_version,
        latest_version: nextLatest || prev.latest_version,
      }));
      setHasUpdate(response.has_update === true);
      if (response.has_update) {
        toast({
          type: "info",
          title: "发现新版本",
          description: `${nextCurrent || "未知"} → ${nextLatest || "未知"}`,
        });
      } else {
        toast({
          type: "success",
          title: "已是最新版本",
          description: `当前版本 ${nextCurrent || "未知"}`,
        });
      }
      if (typeof refreshState === "function") await refreshState();
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      toast({
        type: "error",
        title: "检查更新失败",
        description: errorMessage(err, "无法检查工具更新"),
      });
    } finally {
      if (mountedRef.current) setCheckingUpdate(false);
    }
  };

  const handleExecuteUpdate = async () => {
    if (!representativeTool || updating || checkingUpdate) return;
    const toolIdAtStart = representativeTool.id;
    const seq = ++updateSeqRef.current;
    setUpdating(true);
    setProgress({
      status: "preparing",
      percent: 0,
      message: "正在初始化更新任务…",
    });
    try {
      const response = await executeManagedToolUpdate(toolIdAtStart);
      if (!mountedRef.current || updateSeqRef.current !== seq) return;
      if (response.success === false) {
        setUpdating(false);
        setProgress(null);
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
        if (!mountedRef.current || updateSeqRef.current !== seq) return;
        try {
          const snapshot = await fetchToolUpdateProgress(toolIdAtStart);
          if (!mountedRef.current || updateSeqRef.current !== seq) return;
          pollFailures = 0;
          setProgress(snapshot);
          const status = (snapshot.status || "").toLowerCase();
          if (UPDATE_TERMINAL_STATUSES.has(status)) {
            setUpdating(false);
            stopUpdatePolling();
            if (UPDATE_SUCCESS_STATUSES.has(status)) {
              if (latestVersionLabel) {
                setUpdateConfig((prev) => ({
                  ...prev,
                  current_version:
                    prev.latest_version || prev.current_version,
                  latest_version: prev.latest_version,
                }));
              }
              setHasUpdate(false);
              if (typeof refreshState === "function") await refreshState();
              toast({
                type: "success",
                title: "工具更新完成",
                description: snapshot.message || "更新已完成",
              });
            } else if (UPDATE_FAILURE_STATUSES.has(status)) {
              toast({
                type: "error",
                title: "工具更新失败",
                description: snapshot.error || snapshot.message || "更新失败",
              });
            }
            return;
          }
          updatePollRef.current = window.setTimeout(() => {
            void poll();
          }, UPDATE_POLL_INTERVAL_MS);
        } catch (err: unknown) {
          if (!mountedRef.current || updateSeqRef.current !== seq) return;
          pollFailures += 1;
          if (pollFailures >= 5) {
            setUpdating(false);
            const message = errorMessage(err, "查询更新进度失败");
            setProgress((prev) =>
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
      void poll();
    } catch (err: unknown) {
      if (!mountedRef.current || updateSeqRef.current !== seq) return;
      setUpdating(false);
      setProgress(null);
      toast({
        type: "error",
        title: "无法启动更新",
        description: errorMessage(err, "启动更新失败"),
      });
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!representativeTool || saving) return;
    setSaving(true);
    setError(null);
    try {
      const payload: ManagedToolSavePayload = {
        representative_tool_id: representativeTool.id,
        adapter_id: adapter.trim() || "generic",
        root_dir: rootDir.trim(),
        cli_exec_path: cliExecPath.trim(),
        gui_exec_path: guiExecPath.trim(),
        web_ui_url: webUiUrl.trim(),
        require_admin: requireAdmin,
        update: {
          ...updateConfig,
          method: updateConfig.method,
          github_repo: (updateConfig.github_repo ?? "").trim(),
          builtin_updater_cmd: (updateConfig.builtin_updater_cmd ?? "").trim(),
          branch: (updateConfig.branch ?? "").trim() || "main",
        },
      };
      const response = await saveManagedTool(payload);
      if (response.success === false) {
        setError("保存工具设置失败");
        return;
      }
      const savedUpdate = response.tool_unit?.update;
      if (savedUpdate) {
        setUpdateConfig(mergeUpdateConfig(savedUpdate));
      }
      if (typeof refreshState === "function") await refreshState();
      toast({
        type: "success",
        title: "工具设置已保存",
        description:
          siblingCount > 1
            ? `已同步至 ${response.synced_tool_ids?.length || siblingCount} 个流程卡`
            : representativeTool.name || representativeTool.id,
      });
      onSaved?.();
      onClose();
    } catch (err: unknown) {
      const message = errorMessage(err, "保存工具设置失败");
      setError(message);
      toast({
        type: "error",
        title: "保存工具设置失败",
        description: message,
      });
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
          className="optical-dialog gab-modal-enter flex max-h-[88vh] w-full max-w-[680px] flex-col overflow-hidden rounded-opt-xl bg-surface-2 shadow-[var(--gab-shadow-modal)] outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-busy={busy || updating || undefined}
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-4">
              <div className="min-w-0">
                <p className="gab-eyebrow">TOOL SETTINGS · 工具设置</p>
                <h2
                  id={titleId}
                  className="optical-display-cjk mt-1 text-base font-semibold tracking-tight text-ink-primary"
                >
                  {representativeTool?.name || representativeTool?.id || "工具设置"}
                </h2>
                <p id={descId} className="mt-1 text-xs leading-5 text-ink-secondary">
                  配置工具本体共享字段；保存后同目录流程卡将同步更新，各流程的运行参数与预设保持不变。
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
              className="min-h-0 flex-1 overflow-hidden"
              viewportClassName="h-full space-y-4 px-5 py-4"
              meltSurface="surface-2"
            >
              {siblingCount > 1 ? (
                <div className="flex items-center gap-2 rounded-opt-md bg-surface-1 px-3 py-2">
                  <span className="inline-flex h-5 shrink-0 items-center rounded-opt-sm bg-accent-bg px-1.5 text-[11px] font-medium text-accent-fg">
                    同步
                  </span>
                  <span className="text-xs leading-5 text-ink-secondary">
                    {`保存后将自动同步至同目录下的 ${siblingCount} 个流程卡`}
                  </span>
                </div>
              ) : null}

              <div className="space-y-3">
                <div>
                  <span className={FIELD_LABEL_CLASS}>
                    适配器 (adapter_id)
                  </span>
                  <div className="mt-1.5">
                    <OpticalSelect
                      options={adapterOptions}
                      value={adapter}
                      onChange={setAdapter}
                      ariaLabel="适配器"
                      placeholder="选择适配器"
                      disabled={busy}
                      size="md"
                      className="w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor={rootDirId} className={FIELD_LABEL_CLASS}>
                    脚本根目录 (root_dir)
                  </label>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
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
                      placeholder="例如 tools/my-tool 或 D:\Tools\MyTool"
                      className={`${INPUT_MONO_CLASS} min-w-0 flex-1 basis-56`}
                    />
                    <button
                      type="button"
                      onClick={() => void handleInspectDirectory()}
                      disabled={busy || inspecting}
                      aria-busy={inspecting || undefined}
                      className={`${MODAL_BTN_CLASS} optical-btn-tonal`}
                    >
                      {inspecting ? (
                        <RefreshCw
                          className="h-3.5 w-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Search className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      自动探测目录
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-ink-secondary">
                    探测目录后将自动填充适配器、CLI / GUI 路径与更新仓库信息。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label htmlFor={cliExecId} className={FIELD_LABEL_CLASS}>
                      CLI 程序路径 (cli_exec_path)
                    </label>
                    <input
                      id={cliExecId}
                      type="text"
                      value={cliExecPath}
                      onChange={(event) => setCliExecPath(event.target.value)}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="可留空，自动探测或使用相对路径"
                      className={`${INPUT_MONO_CLASS} mt-1.5`}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={guiExecId} className={FIELD_LABEL_CLASS}>
                      GUI 程序路径 (gui_exec_path)
                    </label>
                    <input
                      id={guiExecId}
                      type="text"
                      value={guiExecPath}
                      onChange={(event) => setGuiExecPath(event.target.value)}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="可留空，例如 MyTool.exe"
                      className={`${INPUT_MONO_CLASS} mt-1.5`}
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor={webUiId} className={FIELD_LABEL_CLASS}>
                    WebUI 地址 (web_ui_url)
                  </label>
                  <input
                    id={webUiId}
                    type="text"
                    value={webUiUrl}
                    onChange={(event) => setWebUiUrl(event.target.value)}
                    disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="可选，例如 http://127.0.0.1:8080"
                    className={`${INPUT_MONO_CLASS} mt-1.5`}
                  />
                </div>

                <div className="flex items-start justify-between gap-3 py-1">
                  <div className="min-w-0">
                    <p
                      id={requireAdminId}
                      className="text-xs font-medium text-ink-secondary"
                    >
                      需要管理员权限 (require_admin)
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-ink-muted">
                      启动脚本或更新工具时以管理员权限运行。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={requireAdmin}
                    aria-labelledby={requireAdminId}
                    disabled={busy}
                    onClick={() => setRequireAdmin((prev) => !prev)}
                    className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <section className="space-y-3 rounded-opt-md bg-surface-1 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold tracking-tight text-ink-primary">
                      统一更新 (updater)
                    </h3>
                    <p className="mt-0.5 text-xs leading-5 text-ink-secondary">
                      检测与更新将作用于当前工具本体的全部同目录流程卡。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`${MODAL_PILL_CLASS} bg-surface-3 text-ink-secondary`}>
                      {`本地: ${localVersionLabel || "未知"}`}
                    </span>
                    <span
                      className={`${MODAL_PILL_CLASS} bg-surface-3 ${
                        hasUpdate ? "text-status-warning" : "text-status-success"
                      }`}
                    >
                      {`最新: ${latestVersionLabel || "未知"}`}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCheckUpdate()}
                    disabled={!canOperate || checkingUpdate || updating}
                    aria-busy={checkingUpdate || undefined}
                    className={`${MODAL_BTN_CLASS} optical-btn-tonal`}
                  >
                    {checkingUpdate ? (
                      <RefreshCw
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : null}
                    检测更新
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExecuteUpdate()}
                    disabled={!canOperate || updating || checkingUpdate}
                    aria-busy={updating || undefined}
                    className={`${MODAL_BTN_CLASS} optical-btn-primary`}
                  >
                    {updating ? (
                      <RefreshCw
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : null}
                    {updating ? "更新中…" : "立即更新"}
                  </button>
                </div>

                {progress ? (
                  <div className="rounded-opt-md bg-surface-2 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span
                        className={`min-w-0 truncate ${
                          progressIsError
                            ? "text-status-danger"
                            : "text-ink-secondary"
                        }`}
                        title={progressMessage}
                      >
                        {progressMessage}
                      </span>
                      <span className="optical-tabular shrink-0 font-mono tabular-nums text-ink-primary">
                        {`${Math.round(progressPercent)}%`}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                      <div
                        className={`h-full rounded-full transition-all duration-200 ${
                          progressIsError ? "bg-status-danger" : "bg-accent-fg"
                        }`}
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                    {progress.speed_str ? (
                      <p className="mt-1.5 font-mono text-xs text-ink-muted">
                        {progress.speed_str}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <span className={FIELD_LABEL_CLASS}>
                      更新方式 (update.method)
                    </span>
                    <div className="mt-1.5">
                      <OpticalSelect
                        options={UPDATE_METHOD_SELECT_OPTIONS}
                        value={updateConfig.method}
                        onChange={(next) =>
                          setUpdateConfig((prev) => ({ ...prev, method: next }))
                        }
                        ariaLabel="更新方式"
                        placeholder="选择更新方式"
                        disabled={busy}
                        size="md"
                        className="w-full"
                        triggerClassName="w-full"
                      />
                    </div>
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={githubRepoId} className={FIELD_LABEL_CLASS}>
                      GitHub 仓库 (github_repo)
                    </label>
                    <input
                      id={githubRepoId}
                      type="text"
                      value={updateConfig.github_repo ?? ""}
                      onChange={(event) =>
                        setUpdateConfig((prev) => ({
                          ...prev,
                          github_repo: event.target.value,
                        }))
                      }
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="owner/repo"
                      className={`${INPUT_MONO_CLASS} mt-1.5`}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={builtinCmdId} className={FIELD_LABEL_CLASS}>
                      内置更新命令 (builtin_updater_cmd)
                    </label>
                    <input
                      id={builtinCmdId}
                      type="text"
                      value={updateConfig.builtin_updater_cmd ?? ""}
                      onChange={(event) =>
                        setUpdateConfig((prev) => ({
                          ...prev,
                          builtin_updater_cmd: event.target.value,
                        }))
                      }
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="例如 update.exe --silent"
                      className={`${INPUT_MONO_CLASS} mt-1.5`}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={branchId} className={FIELD_LABEL_CLASS}>
                      Git 分支 (branch)
                    </label>
                    <input
                      id={branchId}
                      type="text"
                      value={updateConfig.branch ?? ""}
                      onChange={(event) =>
                        setUpdateConfig((prev) => ({
                          ...prev,
                          branch: event.target.value,
                        }))
                      }
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="main"
                      className={`${INPUT_MONO_CLASS} mt-1.5`}
                    />
                  </div>
                </div>
              </section>

              {error ? (
                <p
                  role="alert"
                  className="text-xs leading-5 text-status-danger"
                >
                  {error}
                </p>
              ) : null}
            </OpticalScrollArea>

            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 pb-4 pt-2">
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                className={`${MODAL_BTN_CLASS} optical-btn-tonal`}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !representativeTool}
                className={`${MODAL_BTN_CLASS} optical-btn-primary`}
              >
                {saving ? "保存中…" : "保存工具设置"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ToolSettingsModal;
