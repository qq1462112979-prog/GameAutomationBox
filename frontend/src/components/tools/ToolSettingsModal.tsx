import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { RefreshCw, Search, Trash2 } from "lucide-react";
import {
  ApiError,
  deleteManagedTool,
  inspectToolDir as inspectToolDirectory,
  saveManagedTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ManagedToolSavePayload,
  ToolConfig,
  ToolUpdateConfig,
  UpdateMethod,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { useToolUpdateRunner } from "../../hooks/useToolUpdateRunner.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { configStore, useSettings } from "../../store/index.js";
import { ModalShell, useConfirm, useToast } from "../overlay/index.js";
import { describeError, Field, SectionGroup, SwitchRow } from "../ui/FormPrimitives.js";
import { GabButton, OpticalInput } from "../ui/index.js";
import { AutoSaveStatusIndicator } from "./AutoSaveStatus.js";
import {
  UPDATE_METHOD_OPTIONS,
  createDefaultToolUpdate,
  formatVersionLabel,
} from "./toolsConstants.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ToolSettingsModalProps {
  open: boolean;
  representativeTool: ToolConfig | null;
  siblingCount: number;
  adapters: AdapterSummary[];
  onClose: () => void;
  onSaved?: () => void;
  onDeleted?: (representativeToolId: string) => void;
}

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

function normalizeUpdateMethod(
  value: string | undefined
): UpdateMethod | undefined {
  if (
    value === "github_release" ||
    value === "builtin" ||
    value === "git_pull"
  ) {
    return value;
  }
  return undefined;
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
    builtin_updater_cmd:
      source.builtin_updater_cmd ?? defaults.builtin_updater_cmd,
    branch: source.branch ?? defaults.branch,
    current_version: source.current_version ?? defaults.current_version,
    latest_version: source.latest_version ?? defaults.latest_version,
    last_check_time: source.last_check_time ?? defaults.last_check_time,
  };
}

/**
 * Tool-level shared settings modal (Tool layer SSOT).
 * Uses `ModalShell`, shared `useToolUpdateRunner` (graceful initial-idle polling),
 * and exposes P0 **Delete Tool Group** danger action in footer.
 */
export function ToolSettingsModal({
  open,
  representativeTool,
  siblingCount,
  adapters,
  onClose,
  onSaved,
  onDeleted,
}: ToolSettingsModalProps) {
  const idPrefix = useId();
  const rootDirId = `${idPrefix}-root-dir`;
  const cliExecId = `${idPrefix}-cli-exec`;
  const guiExecId = `${idPrefix}-gui-exec`;
  const webUiId = `${idPrefix}-web-ui`;
  const githubRepoId = `${idPrefix}-github-repo`;
  const builtinCmdId = `${idPrefix}-builtin-cmd`;
  const branchId = `${idPrefix}-branch`;

  const mountedRef = useRef(true);
  const inspectSeqRef = useRef(0);

  const toast = useToast();
  const confirm = useConfirm();
  const settings = useSettings();
  const updateRunner = useToolUpdateRunner();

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
  const [deleting, setDeleting] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);
  const skipAutoSaveRef = useRef(true);
  const immediateSaveRef = useRef(false);

  const toolId = representativeTool?.id ?? "";
  const checkingUpdate = toolId ? updateRunner.isChecking(toolId) : false;
  const updating = toolId ? updateRunner.isUpdating(toolId) : false;
  const progress = toolId ? updateRunner.getProgress(toolId) : null;

  const buildPayload = useCallback((): ManagedToolSavePayload | null => {
    if (!representativeTool) return null;
    return {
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
  }, [
    adapter,
    cliExecPath,
    guiExecPath,
    representativeTool,
    requireAdmin,
    rootDir,
    updateConfig,
    webUiUrl,
  ]);

  const {
    schedule: scheduleSave,
    flush: flushSave,
    status: saveStatus,
    errorMessage: saveError,
    clearStatus: clearSaveStatus,
  } = useAutoSave<ManagedToolSavePayload>({
    save: async (payload) => {
      const response = await saveManagedTool(payload);
      if (response.success === false) {
        throw new Error("保存工具设置失败");
      }
      const savedUpdate = response.tool_unit?.update;
      if (savedUpdate) {
        skipAutoSaveRef.current = true;
        setUpdateConfig(mergeUpdateConfig(savedUpdate));
      }
      await configStore.refreshAll({ force: true });
      onSaved?.();
    },
    debounceMs: 450,
    onRollback: () => {
      if (!representativeTool) return;
      const rawAdapter = (representativeTool.adapter_id ?? "").trim();
      setAdapter(
        rawAdapter && rawAdapter !== "generic" ? rawAdapter : "generic"
      );
      setRootDir(representativeTool.root_dir ?? "");
      setCliExecPath(representativeTool.cli_exec_path ?? "");
      setGuiExecPath(representativeTool.gui_exec_path ?? "");
      setWebUiUrl(representativeTool.web_ui_url ?? "");
      setRequireAdmin(Boolean(representativeTool.require_admin));
      setUpdateConfig(mergeUpdateConfig(representativeTool.update));
    },
    onError: (err) => {
      const message = describeError(err, "保存工具设置失败");
      setError(message);
      toast.push({
        tone: "error",
        title: "保存工具设置失败",
        description: message,
      });
    },
  });

  const saving = saveStatus === "saving";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectSeqRef.current += 1;
    };
  }, []);

  // Hydrate form state when opened or switching target tool.
  useEffect(() => {
    if (!open || !representativeTool) return;
    skipAutoSaveRef.current = true;
    clearSaveStatus();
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
    setDeleting(false);
    setInspecting(false);
    inspectSeqRef.current += 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, toolId]);

  // Auto-save non-destructive tool settings (debounced for text, immediate for toggles/selects).
  useEffect(() => {
    if (!open || !representativeTool) return;
    if (skipAutoSaveRef.current) {
      skipAutoSaveRef.current = false;
      return;
    }
    const payload = buildPayload();
    if (!payload) return;
    const immediate = immediateSaveRef.current;
    immediateSaveRef.current = false;
    if (immediate) {
      void flushSave(payload);
    } else {
      scheduleSave(payload);
    }
  }, [
    adapter,
    buildPayload,
    cliExecPath,
    flushSave,
    guiExecPath,
    open,
    representativeTool,
    requireAdmin,
    rootDir,
    scheduleSave,
    updateConfig,
    webUiUrl,
  ]);

  const markImmediate = useCallback(() => {
    immediateSaveRef.current = true;
  }, []);

  const { cancelUpdate } = updateRunner;

  // Cancel active modal-local update poll if modal closes.
  useEffect(() => {
    if (open) return;
    cancelUpdate();
  }, [open, cancelUpdate]);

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
  const progressPercent = progress ? Math.round(progress.percent) : 0;
  const progressIsError = progress?.isError === true;
  const progressMessage = progress
    ? progress.error ||
      progress.message ||
      UPDATE_STATUS_LABELS[progress.status] ||
      (updating ? "正在更新…" : "更新任务已结束")
    : "";

  const busy = saving || deleting;
  const canOperate = Boolean(representativeTool) && !busy;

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
      adapter.trim() && adapter.trim() !== "generic"
        ? adapter.trim()
        : undefined;
    try {
      const response = await inspectToolDirectory(trimmedRoot, explicitAdapter);
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      if (!response.valid) {
        const message = response.error || "目录探测未通过校验";
        setError(message);
        toast.push({
          tone: "warning",
          title: "目录探测未通过",
          description: message,
        });
        return;
      }
      if (response.adapter_id) {
        const nextAdapter = response.adapter_id.trim();
        setAdapter(
          nextAdapter && nextAdapter !== "generic" ? nextAdapter : "generic"
        );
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
      toast.push({
        tone: "success",
        title: "目录探测完成",
        description: response.resolved_root_dir || trimmedRoot,
      });
    } catch (err: unknown) {
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      const message = describeError(err, "目录探测失败");
      setError(message);
      toast.push({
        tone: "error",
        title: "目录探测失败",
        description: message,
      });
    } finally {
      if (inspectSeqRef.current === seq) setInspecting(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (!representativeTool || !canOperate || checkingUpdate || updating) return;
    setError(null);
    const result = await updateRunner.checkUpdate(representativeTool);
    if (!mountedRef.current || !result.success) return;
    skipAutoSaveRef.current = true;
    setUpdateConfig((prev) => ({
      ...prev,
      current_version: result.currentVersion || prev.current_version,
      latest_version: result.latestVersion || prev.latest_version,
    }));
    setHasUpdate(result.hasUpdate);
  };

  const handleExecuteUpdate = async () => {
    if (!representativeTool || !canOperate || updating || checkingUpdate) return;
    setError(null);
    await updateRunner.executeUpdate(representativeTool, {
      onComplete: (_snapshot, succeeded) => {
        if (!mountedRef.current || !succeeded) return;
        skipAutoSaveRef.current = true;
        setUpdateConfig((prev) => ({
          ...prev,
          current_version: prev.latest_version || prev.current_version,
        }));
        setHasUpdate(false);
      },
    });
  };

  const handleDeleteToolGroup = async () => {
    if (!representativeTool || busy) return;
    const toolName = (
      representativeTool.name ||
      representativeTool.id ||
      "未命名工具"
    ).trim();
    const needConfirm = settings.confirm_before_delete !== false;
    if (needConfirm) {
      const confirmed = await confirm({
        title: "删除整个工具组？",
        description: `确定删除工具「${toolName}」及其全部 ${siblingCount} 个流程配置吗？此操作不会删除磁盘上的工具本体文件，但会移除关联的流水线步骤与定时引用。`,
        details: [
          `工具根目录：${(representativeTool.root_dir ?? "").trim() || "未绑定"}`,
          `适配器：${adapter}`,
          `包含流程：${siblingCount} 个`,
        ],
        confirmLabel: "删除工具组",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    setDeleting(true);
    setError(null);
    try {
      const res = await deleteManagedTool(representativeTool.id);
      if (res.success === false || res.error) {
        const errMsg = res.error || "服务端未确认删除工具组";
        setError(errMsg);
        toast.push({
          tone: "error",
          title: "删除工具组失败",
          description: errMsg,
        });
        return;
      }
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: "工具组已删除",
        description: `已删除「${toolName}」（共移除 ${res.deleted_count || siblingCount} 个流程）`,
      });
      onDeleted?.(representativeTool.id);
      onClose();
    } catch (err: unknown) {
      const isConflict = err instanceof ApiError && err.status === 409;
      const errMsg = isConflict
        ? err.message || "该工具组下仍有正在运行的流程，请先停止后再删除"
        : describeError(err, "删除工具组失败");
      setError(errMsg);
      toast.push({
        tone: "error",
        title: isConflict ? "无法删除：存在运行中的流程" : "删除工具组失败",
        description: errMsg,
      });
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="lg"
      heightMode="fixed"
      busy={busy}
      eyebrow="TOOL SETTINGS · 工具设置"
      title={representativeTool?.name || representativeTool?.id || "工具设置"}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {representativeTool ? (
              <GabButton
                size="sm"
                variant="danger"
                onClick={() => void handleDeleteToolGroup()}
                disabled={busy || updating}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {deleting ? "删除中…" : "删除工具组"}
              </GabButton>
            ) : null}
            {error || saveError ? (
              <span
                role="alert"
                title={error ?? saveError ?? undefined}
                className="optical-field-error min-w-0 flex-1 truncate text-xs"
              >
                {error ?? saveError}
              </span>
            ) : null}
          </div>
          <AutoSaveStatusIndicator
            status={saveStatus}
            errorMessage={saveError}
          />
        </div>
      }
    >
      <form
        onSubmit={(event) => event.preventDefault()}
        noValidate
        className="gab-form-shell space-y-5"
      >
        {siblingCount > 1 ? (
          <div className="flex items-center gap-2 rounded-opt-md bg-surface-3/45 px-3 py-2">
            <span className="gab-type-meta leading-5 text-ink-secondary">
              {`修改将自动保存并同步至同目录下的 ${siblingCount} 个流程卡`}
            </span>
          </div>
        ) : null}

        <SectionGroup
          index="01"
          title="工具本体"
          bodyClassName="space-y-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="适配器" className="max-w-xs">
              <OpticalSelect
                options={adapterOptions}
                value={adapter}
                surface="z3"
                onChange={(next) => {
                  markImmediate();
                  setAdapter(next);
                }}
                ariaLabel="适配器"
                placeholder="选择适配器"
                disabled={busy}
                size="md"
                className="w-full"
                triggerClassName="w-full"
              />
            </Field>

            <Field label="WebUI 地址" htmlFor={webUiId}>
              <OpticalInput
                id={webUiId}
                type="text"
                surface="z3"
                aria-label="WebUI 地址 (web_ui_url)"
                value={webUiUrl}
                onChange={(event) => setWebUiUrl(event.target.value)}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="可选，例如 http://127.0.0.1:8080"
                className="font-mono text-xs"
              />
            </Field>
          </div>

          <Field label="脚本根目录" htmlFor={rootDirId}>
            <div className="flex flex-wrap items-center gap-1.5">
              <OpticalInput
                id={rootDirId}
                type="text"
                surface="z3"
                aria-label="脚本根目录 (root_dir)"
                value={rootDir}
                onChange={(event) => {
                  setRootDir(event.target.value);
                  if (error) setError(null);
                }}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="例如 tools/my-tool 或 D:\Tools\MyTool"
                wrapperClassName="min-w-0 flex-1 basis-56"
                className="font-mono text-xs"
              />
              <GabButton
                size="sm"
                variant="secondary"
                iconOnly
                onClick={() => void handleInspectDirectory()}
                disabled={busy || inspecting}
                aria-busy={inspecting || undefined}
                title={inspecting ? "正在探测目录…" : "自动探测目录"}
                aria-label={inspecting ? "正在探测目录…" : "自动探测目录"}
              >
                {inspecting ? (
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="CLI 程序路径" htmlFor={cliExecId}>
              <OpticalInput
                id={cliExecId}
                type="text"
                surface="z3"
                aria-label="CLI 程序路径 (cli_exec_path)"
                value={cliExecPath}
                onChange={(event) => setCliExecPath(event.target.value)}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="可留空，自动探测或使用相对路径"
                className="font-mono text-xs"
              />
            </Field>
            <Field label="GUI 程序路径" htmlFor={guiExecId}>
              <OpticalInput
                id={guiExecId}
                type="text"
                surface="z3"
                aria-label="GUI 程序路径 (gui_exec_path)"
                value={guiExecPath}
                onChange={(event) => setGuiExecPath(event.target.value)}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="可留空，例如 MyTool.exe"
                className="font-mono text-xs"
              />
            </Field>
          </div>

          <div className="border-t border-divider">
            <SwitchRow
              label="需要管理员权限"
              checked={requireAdmin}
              disabled={busy}
              onChange={(checked) => {
                markImmediate();
                setRequireAdmin(checked);
              }}
            />
          </div>
        </SectionGroup>

        <SectionGroup
          index="02"
          title="统一更新"
          divider
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="gab-badge gab-badge-gray gab-badge-sm optical-tabular font-mono">
                {`本地: ${localVersionLabel || "未知"}`}
              </span>
              <span
                className={`gab-badge gab-badge-sm optical-tabular font-mono ${
                  hasUpdate ? "gab-badge-amber" : "gab-badge-green"
                }`}
              >
                {`最新: ${latestVersionLabel || "未知"}`}
              </span>
            </div>
          }
          bodyClassName="space-y-4"
        >

          <div className="flex flex-wrap items-center gap-1.5">
            <GabButton
              size="md"
              variant="secondary"
              onClick={() => void handleCheckUpdate()}
              disabled={!canOperate || checkingUpdate || updating}
              aria-busy={checkingUpdate || undefined}
            >
              {checkingUpdate ? (
                <RefreshCw
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              检测更新
            </GabButton>
            <GabButton
              size="md"
              variant="primary"
              onClick={() => void handleExecuteUpdate()}
              disabled={!canOperate || updating || checkingUpdate}
              aria-busy={updating || undefined}
            >
              {updating ? (
                <RefreshCw
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              {updating ? "更新中…" : "立即更新"}
            </GabButton>
          </div>

          {progress ? (
            <div className="rounded-opt-md bg-surface-3/45 px-3 py-2.5">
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
                  {`${progressPercent}%`}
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
            <Field label="更新方式">
              <OpticalSelect
                options={UPDATE_METHOD_SELECT_OPTIONS}
                value={updateConfig.method}
                surface="z3"
                onChange={(next) => {
                  markImmediate();
                  setUpdateConfig((prev) => ({ ...prev, method: next }));
                }}
                ariaLabel="更新方式"
                placeholder="选择更新方式"
                disabled={busy}
                size="md"
                className="w-full"
                triggerClassName="w-full"
              />
            </Field>
            <Field label="GitHub 仓库" htmlFor={githubRepoId}>
              <OpticalInput
                id={githubRepoId}
                type="text"
                surface="z3"
                aria-label="GitHub 仓库 (github_repo)"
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
                className="font-mono text-xs"
              />
            </Field>
            <Field
              label="内置更新命令"
              htmlFor={builtinCmdId}
            >
              <OpticalInput
                id={builtinCmdId}
                type="text"
                surface="z3"
                aria-label="内置更新命令 (builtin_updater_cmd)"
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
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Git 分支" htmlFor={branchId} className="max-w-xs">
              <OpticalInput
                id={branchId}
                type="text"
                surface="z3"
                aria-label="Git 分支 (branch)"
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
                className="font-mono text-xs"
              />
            </Field>
          </div>
        </SectionGroup>
      </form>
    </ModalShell>
  );
}

export default ToolSettingsModal;
