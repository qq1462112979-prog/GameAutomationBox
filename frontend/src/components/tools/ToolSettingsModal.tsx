import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { RefreshCw, Search, Trash2 } from "lucide-react";
import {
  ApiError,
  deleteTool,
  inspectTool,
  saveTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ToolEntry,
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
  formatVersionDisplay,
  formatVersionLabel,
  generateToolShortId,
  isNewerVersion,
  rootDirBasename,
} from "./toolsConstants.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ToolSettingsModalProps {
  open: boolean;
  mode?: "edit" | "create";
  tool?: ToolEntry | null;
  /** Backward-compatible alias for the target tool. */
  representativeTool?: ToolEntry | null;
  initialGameId?: string;
  processCount?: number;
  /** Backward-compatible alias for processCount. */
  siblingCount?: number;
  adapters: AdapterSummary[];
  onClose: () => void;
  onSaved?: (tool?: ToolEntry) => void;
  onDeleted?: (toolId: string) => void;
}

const UPDATE_STATUS_LABELS: Record<string, string> = {
  preparing: "正在准备更新…",
  downloading: "正在下载更新包…",
  extracting: "正在解压并覆盖安装…",
  cancelling: "正在中止更新…",
  completed: "更新已完成",
  cancelled: "更新已取消",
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
 * Tool-entity settings modal (ToolEntry SSOT).
 * Create mode requires an explicit `创建工具` submit and creates 0 processes.
 * Edit mode keeps debounced auto-save for tool-level metadata.
 */
export function ToolSettingsModal({
  open,
  mode = "edit",
  tool: toolProp,
  representativeTool,
  initialGameId = "",
  processCount: processCountProp,
  siblingCount,
  adapters,
  onClose,
  onSaved,
  onDeleted,
}: ToolSettingsModalProps) {
  const tool = toolProp ?? representativeTool ?? null;
  const isCreate = mode === "create";
  const processCount = processCountProp ?? siblingCount ?? 0;

  const idPrefix = useId();
  const nameId = `${idPrefix}-tool-name`;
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

  const [name, setName] = useState("");
  const [adapter, setAdapter] = useState("generic");
  const [rootDir, setRootDir] = useState("");
  const [cliExecPath, setCliExecPath] = useState("");
  const [guiExecPath, setGuiExecPath] = useState("");
  const [webUiUrl, setWebUiUrl] = useState("");
  const [requireAdmin, setRequireAdmin] = useState(false);
  const [notes, setNotes] = useState("");
  const [updateConfig, setUpdateConfig] = useState<ToolUpdateConfig>(() =>
    createDefaultToolUpdate()
  );

  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);
  const skipAutoSaveRef = useRef(true);
  const immediateSaveRef = useRef(false);

  const toolId = tool?.id ?? "";
  const checkingUpdate = toolId ? updateRunner.isChecking(toolId) : false;
  const updating = toolId ? updateRunner.isUpdating(toolId) : false;
  const progress = toolId ? updateRunner.getProgress(toolId) : null;

  const buildPayload = useCallback((): (Partial<ToolEntry> & Pick<ToolEntry, "name">) | null => {
    const trimmedName = name.trim();
    if (!trimmedName) return null;
    return {
      id: tool?.id || generateToolShortId("tool_"),
      game_id: isCreate ? initialGameId : tool?.game_id ?? "",
      name: trimmedName,
      adapter_id: adapter.trim() || "generic",
      root_dir: rootDir.trim(),
      cli_exec_path: cliExecPath.trim(),
      gui_exec_path: guiExecPath.trim(),
      web_ui_url: webUiUrl.trim(),
      require_admin: requireAdmin,
      notes,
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
    initialGameId,
    isCreate,
    name,
    notes,
    requireAdmin,
    rootDir,
    tool?.game_id,
    tool?.id,
    updateConfig,
    webUiUrl,
  ]);

  const {
    schedule: scheduleSave,
    flush: flushSave,
    cancel: cancelSave,
    status: saveStatus,
    errorMessage: saveError,
    clearStatus: clearSaveStatus,
  } = useAutoSave<Partial<ToolEntry> & Pick<ToolEntry, "name">>({
    save: async (payload, ctx) => {
      const response = await saveTool(payload);
      if (response.success === false) {
        throw new Error(response.error || "保存工具设置失败");
      }
      const savedTool = response.tool;
      if (savedTool) {
        configStore.upsertTool(savedTool);
      }
      if (!ctx.isLatest()) return;
      const savedUpdate = savedTool?.update;
      if (savedUpdate) {
        skipAutoSaveRef.current = true;
        setUpdateConfig(mergeUpdateConfig(savedUpdate));
      }
      onSaved?.(savedTool);
    },
    debounceMs: 450,
    rollbackOnValidationError: false,
    onRollback: () => {
      if (!tool) return;
      setName(tool.name ?? "");
      const rawAdapter = (tool.adapter_id ?? "").trim();
      setAdapter(
        rawAdapter && rawAdapter !== "generic" ? rawAdapter : "generic"
      );
      setRootDir(tool.root_dir ?? "");
      setCliExecPath(tool.cli_exec_path ?? "");
      setGuiExecPath(tool.gui_exec_path ?? "");
      setWebUiUrl(tool.web_ui_url ?? "");
      setRequireAdmin(Boolean(tool.require_admin));
      setNotes(tool.notes ?? "");
      setUpdateConfig(mergeUpdateConfig(tool.update));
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectSeqRef.current += 1;
    };
  }, []);

  // Hydrate form state when opened or switching target tool.
  useEffect(() => {
    if (!open) {
      cancelSave();
      return;
    }
    cancelSave();
    skipAutoSaveRef.current = true;
    clearSaveStatus();
    if (isCreate) {
      setName("");
      setAdapter("generic");
      setRootDir("");
      setCliExecPath("");
      setGuiExecPath("");
      setWebUiUrl("");
      setRequireAdmin(false);
      setNotes("");
      setUpdateConfig(createDefaultToolUpdate());
      setHasUpdate(false);
      setError(null);
      setDeleting(false);
      setCreating(false);
      setInspecting(false);
      inspectSeqRef.current += 1;
      return;
    }
    if (!tool) return;
    setName(tool.name ?? "");
    const rawAdapter = (tool.adapter_id ?? "").trim();
    setAdapter(rawAdapter && rawAdapter !== "generic" ? rawAdapter : "generic");
    setRootDir(tool.root_dir ?? "");
    setCliExecPath(tool.cli_exec_path ?? "");
    setGuiExecPath(tool.gui_exec_path ?? "");
    setWebUiUrl(tool.web_ui_url ?? "");
    setRequireAdmin(Boolean(tool.require_admin));
    setNotes(tool.notes ?? "");
    const mergedUpdate = mergeUpdateConfig(tool.update);
    setUpdateConfig(mergedUpdate);
    setHasUpdate(
      isNewerVersion(mergedUpdate.current_version, mergedUpdate.latest_version)
    );
    setError(null);
    setDeleting(false);
    setCreating(false);
    setInspecting(false);
    inspectSeqRef.current += 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, toolId, isCreate]);

  // Auto-save non-destructive tool settings in edit mode only.
  useEffect(() => {
    if (!open || isCreate || !tool) return;
    if (skipAutoSaveRef.current) {
      skipAutoSaveRef.current = false;
      return;
    }
    if (!name.trim()) return;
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
    isCreate,
    name,
    notes,
    open,
    requireAdmin,
    rootDir,
    scheduleSave,
    tool,
    updateConfig,
    webUiUrl,
  ]);

  const markImmediate = useCallback(() => {
    immediateSaveRef.current = true;
  }, []);

  const { cancelUpdate } = updateRunner;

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
      const label = (item.name ?? "").trim();
      options.push({
        value: id,
        label: label && label !== id ? `${label} (${id})` : label || id,
      });
    }
    const current = adapter.trim();
    if (current && !options.some((option) => option.value === current)) {
      options.push({ value: current, label: current });
    }
    return options;
  }, [adapters, adapter]);

  const localVersionLabel = formatVersionDisplay(updateConfig.current_version);
  const latestVersionLabel = formatVersionLabel(updateConfig.latest_version);
  const progressPercent = progress ? Math.round(progress.percent) : 0;
  const progressIsError = progress?.isError === true;
  const progressMessage = progress
    ? progress.error ||
      progress.message ||
      UPDATE_STATUS_LABELS[progress.status] ||
      (updating ? "正在更新…" : "更新任务已结束")
    : "";

  // Background auto-save never disables inputs or dims ModalShell (prevents sync flicker).
  const busy = deleting || creating;
  const canOperate = Boolean(tool) && !isCreate && !busy;

  const handleInspectDirectory = async () => {
    if (isCreate ? busy : !tool || inspecting || busy) return;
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
      const response = await inspectTool(trimmedRoot, explicitAdapter);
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
      setName((prev) => {
        if (prev.trim()) return prev;
        const folderName = rootDirBasename(
          response.resolved_root_dir || trimmedRoot
        );
        return (
          folderName ||
          response.adapter_name?.trim() ||
          response.adapter_id?.trim() ||
          prev
        );
      });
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
    if (!tool || !canOperate || checkingUpdate || updating) return;
    setError(null);
    const result = await updateRunner.checkUpdate(tool);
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
    if (!tool || !canOperate || updating || checkingUpdate) return;
    setError(null);
    await updateRunner.executeUpdate(tool, {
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

  const handleCancelUpdate = async () => {
    if (!tool || !updating) return;
    await updateRunner.requestCancelUpdate(tool);
  };

  const handleCreateTool = async () => {
    if (!isCreate || busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请输入工具名称");
      return;
    }
    const payload = buildPayload();
    if (!payload) {
      setError("请输入工具名称");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await saveTool(payload);
      if (res.success === false) {
        const errMsg = res.error || "创建工具失败";
        setError(errMsg);
        toast.push({ tone: "error", title: "创建工具失败", description: errMsg });
        return;
      }
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: "已创建工具",
        description: res.tool?.name || trimmedName,
      });
      onSaved?.(res.tool);
      onClose();
    } catch (err: unknown) {
      const errMsg = describeError(err, "创建工具失败");
      setError(errMsg);
      toast.push({ tone: "error", title: "创建工具失败", description: errMsg });
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  };

  const handleDeleteTool = async () => {
    if (!tool || busy || isCreate) return;
    const toolName = (tool.name || tool.id || "未命名工具").trim();
    const needConfirm = settings.confirm_before_delete !== false;
    if (needConfirm) {
      const confirmed = await confirm({
        title: "删除工具？",
        description:
          processCount > 0
            ? `确定删除工具「${toolName}」及其全部 ${processCount} 个流程配置吗？此操作不会删除磁盘上的工具本体文件，但会一并移除关联的流水线步骤与定时引用。`
            : `确定删除工具「${toolName}」吗？此操作不会删除磁盘上的工具本体文件，但会一并移除关联的流水线步骤与定时引用。`,
        details: [
          `工具根目录：${(tool.root_dir ?? "").trim() || "未绑定"}`,
          `适配器：${adapter}`,
          `包含流程：${processCount} 个`,
        ],
        confirmLabel: "删除工具",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    cancelSave();
    setDeleting(true);
    setError(null);
    try {
      const res = await deleteTool(tool.id);
      if (res.success === false || res.error) {
        const errMsg = res.error || "服务端未确认删除工具";
        setError(errMsg);
        toast.push({
          tone: "error",
          title: "删除工具失败",
          description: errMsg,
        });
        return;
      }
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: "工具已删除",
        description: `已删除「${toolName}」${
          processCount > 0 ? `（连同 ${processCount} 个流程）` : ""
        }`,
      });
      onDeleted?.(tool.id);
      onClose();
    } catch (err: unknown) {
      const isConflict = err instanceof ApiError && err.status === 409;
      const errMsg = isConflict
        ? err.message || "该工具下仍有正在运行的流程，请先停止后再删除"
        : describeError(err, "删除工具失败");
      setError(errMsg);
      toast.push({
        tone: "error",
        title: isConflict ? "无法删除：存在运行中的流程" : "删除工具失败",
        description: errMsg,
      });
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  const modalTitle = isCreate
    ? "新建工具"
    : (tool?.name || name.trim() || tool?.id || "工具设置");

  const formId = `${idPrefix}-tool-form`;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="lg"
      heightMode="fixed"
      fixedHeight={790}
      busy={busy}
      eyebrow={isCreate ? "NEW TOOL · 新建工具" : "TOOL SETTINGS · 工具设置"}
      title={modalTitle}
      footer={
        isCreate ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {error ? (
              <span
                role="alert"
                title={error}
                className="optical-field-error min-w-0 flex-1 truncate text-xs"
              >
                {error}
              </span>
            ) : null}
            <GabButton
              size="md"
              variant="ghost"
              onClick={onClose}
              disabled={busy}
            >
              取消
            </GabButton>
            <GabButton
              size="md"
              variant="primary"
              type="submit"
              form={formId}
              disabled={busy}
            >
              {creating ? "创建中…" : "创建工具"}
            </GabButton>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {tool ? (
                <GabButton
                  size="sm"
                  variant="danger"
                  onClick={() => void handleDeleteTool()}
                  disabled={busy || updating}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {deleting ? "删除中…" : "删除工具"}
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
        )
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (isCreate) void handleCreateTool();
        }}
        noValidate
        className="optical-section-scope gab-form-shell space-y-5"
      >
        <SectionGroup
          indexed
          title="工具本体"
          bodyClassName="space-y-4"
        >
          <Field label="工具名称" htmlFor={nameId} required>
            <OpticalInput
              id={nameId}
              type="text"
              surface="z3"
              aria-label="工具名称 (name)"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              spellCheck={false}
              autoComplete="off"
              placeholder="例如：MaaFgo 脚本工具"
            />
          </Field>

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

          <SwitchRow
            label="需要管理员权限"
            checked={requireAdmin}
            disabled={busy}
            onChange={(checked) => {
              markImmediate();
              setRequireAdmin(checked);
            }}
          />
        </SectionGroup>

        <SectionGroup
          indexed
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
              <GabButton
                size="sm"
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
              {updating ? (
                <GabButton
                  size="sm"
                  variant="danger"
                  onClick={() => void handleCancelUpdate()}
                  disabled={
                    progress?.isCancelling === true ||
                    progress?.cancellable === false
                  }
                  aria-busy={progress?.isCancelling || undefined}
                >
                  {progress?.isCancelling
                    ? "正在中止…"
                    : progress?.cancellable === false
                      ? "安装中…"
                      : "中止更新"}
                </GabButton>
              ) : (
                <GabButton
                  size="sm"
                  variant="primary"
                  onClick={() => void handleExecuteUpdate()}
                  disabled={!canOperate || checkingUpdate}
                >
                  立即更新
                </GabButton>
              )}
            </div>
          }
          bodyClassName="space-y-4"
        >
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
            <Field label="内置更新命令" htmlFor={builtinCmdId}>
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
