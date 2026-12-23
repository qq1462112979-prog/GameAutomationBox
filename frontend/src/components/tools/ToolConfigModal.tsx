import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  GripVertical,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  deleteToolBlackboxProfile,
  getToolConfigFile,
  getToolConfigSchema,
  getToolConfigSnapshots,
  restoreToolConfigSnapshot,
  saveToolBlackboxProfile,
  saveToolPresetSequence,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ConfigSchemaSlot,
  ConfigSchemaTask,
  ConfigSnapshotItem,
  TaskOverrideItem,
  ToolConfig,
  ToolConfigFileResponse,
  ToolConfigSchemaData,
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
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ToolConfigModalProps {
  open: boolean;
  tool: ToolConfig | null;
  onClose: () => void;
  adapter?: AdapterSummary | null;
}

export interface ToolConfigPanelProps {
  tool: ToolConfig;
  adapter?: AdapterSummary | null;
  embedded?: boolean;
  onSaved?: () => void;
}

type ConfigTab = "sequence" | "blackbox" | "files" | "snapshots";

const TAB_OPTIONS: readonly { value: ConfigTab; label: string }[] = [
  { value: "sequence", label: "任务序列预设" },
  { value: "blackbox", label: "黑盒模板" },
  { value: "files", label: "配置文件只读" },
  { value: "snapshots", label: "配置快照" },
];

const BLACKBOX_STATUS_META: Record<
  string,
  { label: string; className: string }
> = {
  matched: { label: "与磁盘一致", className: "text-status-success" },
  modified: { label: "与磁盘有差异", className: "text-status-warning" },
  missing: { label: "磁盘文件缺失", className: "text-status-danger" },
  invalid_path: { label: "路径不合法", className: "text-status-danger" },
  no_root: { label: "未绑定根目录", className: "text-ink-muted" },
  error: { label: "校验异常", className: "text-status-danger" },
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function extractBlackboxPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const item of value) {
    let path = "";
    if (typeof item === "string") {
      path = item.trim();
    } else if (item && typeof item === "object" && "rel_path" in item) {
      const rel = (item as { rel_path?: unknown }).rel_path;
      if (typeof rel === "string") path = rel.trim();
    }
    if (!path || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return paths;
}

function parseBlackboxPaths(text: string): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const chunk of text.split(/[\r\n,;，；]+/)) {
    const trimmed = chunk.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    paths.push(trimmed);
  }
  return paths;
}

function resolveToolExecutionMode(tool: ToolConfig): string {
  const override = (tool.execution_mode_override ?? "").trim().toLowerCase();
  if (
    override === "cli" ||
    override === "config_driven" ||
    override === "gui_observe"
  ) {
    return override;
  }
  const effective = (
    tool.effective_execution_mode ??
    tool.execution_mode ??
    ""
  )
    .trim()
    .toLowerCase();
  if (
    effective === "cli" ||
    effective === "config_driven" ||
    effective === "gui_observe"
  ) {
    return effective;
  }
  if ((tool.cli_args ?? "").trim()) return "cli";
  if (!(tool.cli_exec_path ?? "").trim() && (tool.gui_exec_path ?? "").trim()) {
    return "gui_observe";
  }
  return "cli";
}

function applyTaskOverrides(
  diskTasks: readonly ConfigSchemaTask[],
  saved: readonly TaskOverrideItem[]
): ConfigSchemaTask[] {
  const byId = new Map<string, ConfigSchemaTask>();
  for (const task of diskTasks) byId.set(task.id, task);

  const merged: ConfigSchemaTask[] = [];
  const seen = new Set<string>();
  for (const override of saved) {
    const id = (override.id || override.name || "").trim();
    if (!id || seen.has(id)) continue;
    const live = byId.get(id);
    if (!live) continue;
    seen.add(id);
    merged.push({ ...live, enabled: Boolean(override.enabled) });
  }
  for (const task of diskTasks) {
    if (!seen.has(task.id)) merged.push({ ...task });
  }
  return merged.map((task, index) => ({ ...task, order: index }));
}

function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatConfigFileBody(response: ToolConfigFileResponse): string {
  const raw =
    typeof response.raw_text === "string" && response.raw_text.trim().length > 0
      ? response.raw_text
      : "";
  if (raw) return raw;

  const content: unknown = response.content;
  if (content !== undefined && content !== null) {
    if (typeof content === "string") return content;
    try {
      const serialized = JSON.stringify(content, null, 2);
      if (typeof serialized === "string") return serialized;
    } catch {
      // Fall through to string coercion for non-serializable values.
    }
    return String(content);
  }
  return "（空文件）";
}

function snapshotKindLabel(kind: string): string {
  if (kind === "override") return "临时覆写";
  if (kind === "manual_backup") return "手动备份";
  return kind || "快照";
}

/**
 * Shared non-destructive config panel: task sequence preset, blackbox profile,
 * read-only config file preview and config snapshot restore.
 */
export function ToolConfigPanel({
  tool,
  adapter = null,
  embedded = false,
  onSaved,
}: ToolConfigPanelProps) {
  const blackboxPathsId = useId();
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const { refreshState } = useGabStore();
  const toast = useGabToast();

  const toolId = tool.id;

  const [activeTab, setActiveTab] = useState<ConfigTab>("sequence");
  const [schemaData, setSchemaData] = useState<ToolConfigSchemaData | null>(
    null
  );
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaNonce, setSchemaNonce] = useState(0);

  const [configOverrideEnabled, setConfigOverrideEnabled] = useState(false);
  const [selectedInstance, setSelectedInstance] = useState("");
  const [selectedSequence, setSelectedSequence] = useState("");
  const [tasks, setTasks] = useState<ConfigSchemaTask[]>([]);
  const [diskTasks, setDiskTasks] = useState<ConfigSchemaTask[]>([]);

  const [blackboxPathsText, setBlackboxPathsText] = useState("");

  const [selectedSlotKey, setSelectedSlotKey] = useState("");
  const [fileData, setFileData] = useState<ToolConfigFileResponse | null>(
    null
  );
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileNonce, setFileNonce] = useState(0);

  const [snapshots, setSnapshots] = useState<ConfigSnapshotItem[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [snapshotsNonce, setSnapshotsNonce] = useState(0);

  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<ConfigSnapshotItem | null>(
    null
  );

  const pendingOverlayRef = useRef(false);
  const preserveTasksRef = useRef(false);
  const schemaRequestSeqRef = useRef(0);

  // Reset local editing state whenever the bound card changes.
  useEffect(() => {
    if (!toolId) return;
    const currentTool = tool;
    const overrideMode = (currentTool?.config_override_mode ?? "sequence")
      .trim()
      .toLowerCase();
    const sequencePresetActive =
      Boolean(currentTool?.config_override_enabled) &&
      overrideMode !== "blackbox";

    setActiveTab(overrideMode === "blackbox" ? "blackbox" : "sequence");
    setSchemaData(null);
    setSchemaLoading(false);
    setSchemaError(null);
    setConfigOverrideEnabled(sequencePresetActive);
    setSelectedInstance((currentTool?.config_instance_id ?? "").trim());
    setSelectedSequence((currentTool?.config_sequence_key ?? "").trim());
    setTasks([]);
    setDiskTasks([]);
    setBlackboxPathsText(
      extractBlackboxPaths(currentTool?.blackbox_profile_files).join("\n")
    );
    setSelectedSlotKey("");
    setFileData(null);
    setFileError(null);
    setFileLoading(false);
    setSnapshots([]);
    setSnapshotsError(null);
    setSnapshotsLoading(false);
    setBusy(false);
    setRestoring(false);
    setError(null);
    setConfirmRestore(null);
    pendingOverlayRef.current = true;
    preserveTasksRef.current = false;
  }, [toolId]);

  // Fetch config schema on mount and when the instance / sequence selector changes.
  useEffect(() => {
    if (!toolId) return;
    const currentTool = tool;
    if (!currentTool.id) return;

    const requestId = schemaRequestSeqRef.current + 1;
    schemaRequestSeqRef.current = requestId;
    setSchemaLoading(true);
    setSchemaError(null);

    getToolConfigSchema(currentTool.id, {
      instance_id: selectedInstance,
      sequence_key: selectedSequence,
    })
      .then((response) => {
        if (requestId !== schemaRequestSeqRef.current) return;
        if (!response.success || !response.data) {
          setSchemaData(null);
          setSchemaError(response.error || "探测工具配置契约失败");
          return;
        }
        const data = response.data;
        setSchemaData(data);

        const sequence = data.task_sequence;
        const seqTasks = sequence?.tasks;
        const rawTasks: ConfigSchemaTask[] = Array.isArray(seqTasks)
          ? seqTasks
          : [];
        const diskTasks = rawTasks.map((task, index) => ({
          ...task,
          order: index,
        }));
        setDiskTasks(diskTasks);

        const overlayPending = pendingOverlayRef.current;
        pendingOverlayRef.current = false;
        const preserveTasks = preserveTasksRef.current;
        preserveTasksRef.current = false;
        if (overlayPending) {
          const savedOverrides = currentTool.task_overrides ?? [];
          const overlayMode =
            (currentTool.config_override_mode ?? "sequence")
              .trim()
              .toLowerCase() !== "blackbox";
          const savedInstance = (currentTool.config_instance_id ?? "").trim();
          const useOverlay =
            Boolean(currentTool.config_override_enabled) &&
            overlayMode &&
            savedOverrides.length > 0 &&
            (!selectedInstance ||
              !savedInstance ||
              savedInstance === selectedInstance);
          setTasks(
            useOverlay ? applyTaskOverrides(diskTasks, savedOverrides) : diskTasks
          );
        } else if (!preserveTasks) {
          setTasks(diskTasks);
        }

        let syncedSelector = false;
        if (!selectedInstance && sequence?.instance_id) {
          setSelectedInstance(sequence.instance_id);
          syncedSelector = true;
        }
        if (!selectedSequence && sequence?.sequence_key) {
          setSelectedSequence(sequence.sequence_key);
          syncedSelector = true;
        }
        if (syncedSelector) preserveTasksRef.current = true;

        const slots = data.config_files ?? [];
        setSelectedSlotKey((prev) => {
          if (prev && slots.some((slot) => slot.key === prev)) return prev;
          const first = slots.find((slot) => slot.exists) ?? slots[0];
          return first ? first.key : "";
        });
      })
      .catch((err: unknown) => {
        if (requestId !== schemaRequestSeqRef.current) return;
        setSchemaData(null);
        setSchemaError(errorMessage(err, "探测工具配置契约失败"));
      })
      .finally(() => {
        if (requestId === schemaRequestSeqRef.current) {
          setSchemaLoading(false);
        }
      });
  }, [toolId, selectedInstance, selectedSequence, schemaNonce]);

  // Read-only preview for the selected config file slot.
  useEffect(() => {
    if (!toolId || !selectedSlotKey) {
      setFileData(null);
      setFileError(null);
      return;
    }
    let cancelled = false;
    setFileLoading(true);
    setFileError(null);
    getToolConfigFile(toolId, selectedSlotKey)
      .then((response) => {
        if (cancelled) return;
        if (!response.success) {
          setFileData(null);
          setFileError(response.error || "读取配置文件失败");
          return;
        }
        setFileData(response);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFileData(null);
        setFileError(errorMessage(err, "读取配置文件失败"));
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toolId, selectedSlotKey, fileNonce]);

  // Load config snapshots for this tool.
  useEffect(() => {
    if (!toolId) return;
    let cancelled = false;
    setSnapshotsLoading(true);
    setSnapshotsError(null);
    getToolConfigSnapshots(toolId)
      .then((response) => {
        if (cancelled) return;
        setSnapshots(Array.isArray(response.snapshots) ? response.snapshots : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSnapshotsError(errorMessage(err, "读取配置快照失败"));
      })
      .finally(() => {
        if (!cancelled) setSnapshotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toolId, snapshotsNonce]);

  // Keep viewport overlay state in sync while nested ConfirmDialog is open.
  useEffect(() => {
    if (embedded || confirmRestore !== null) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [embedded, confirmRestore, setOverlayOpen]);

  const instances = useMemo(
    () => schemaData?.task_sequence?.instances ?? [],
    [schemaData]
  );
  const availableSequences = useMemo(
    () => schemaData?.task_sequence?.available_sequences ?? [],
    [schemaData]
  );
  const configSlots = useMemo<readonly ConfigSchemaSlot[]>(
    () => schemaData?.config_files ?? [],
    [schemaData]
  );
  const blackboxStatus = useMemo(
    () => schemaData?.blackbox_status ?? [],
    [schemaData]
  );
  const diskTaskInfo = useMemo(() => {
    const map = new Map<string, { enabled: boolean; order: number }>();
    diskTasks.forEach((task, index) => {
      map.set(task.id, { enabled: Boolean(task.enabled), order: index });
    });
    return map;
  }, [diskTasks]);
  const blackboxPathList = useMemo(
    () => parseBlackboxPaths(blackboxPathsText),
    [blackboxPathsText]
  );

  const instanceOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = instances.map((instance) => ({
      value: instance.id,
      label: `${instance.label || instance.id}${
        instance.active ? " · 当前激活" : ""
      }`,
    }));
    if (selectedInstance && !options.some((opt) => opt.value === selectedInstance)) {
      options.push({ value: selectedInstance, label: selectedInstance });
    }
    return options;
  }, [instances, selectedInstance]);

  const sequenceOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = availableSequences.map((item) => ({
      value: item.key,
      label: item.label || item.key,
    }));
    if (
      selectedSequence &&
      !options.some((opt) => opt.value === selectedSequence)
    ) {
      options.push({ value: selectedSequence, label: selectedSequence });
    }
    return options;
  }, [availableSequences, selectedSequence]);

  const refreshSchemaDisk = useCallback(() => {
    pendingOverlayRef.current = false;
    setError(null);
    setSchemaNonce((n) => n + 1);
  }, []);

  const handleToggleTask = (taskId: string) => {
    if (busy || schemaLoading) return;
    setTasks((prev) =>
      prev.map((task) =>
        task.id === taskId ? { ...task, enabled: !task.enabled } : task
      )
    );
  };

  const handleEnableAll = () => {
    setTasks((prev) => prev.map((task) => ({ ...task, enabled: true })));
  };

  const handleDisableAll = () => {
    setTasks((prev) => prev.map((task) => ({ ...task, enabled: false })));
  };

  const handleSaveSequence = async () => {
    if (!tool || busy || schemaLoading) return;
    setBusy(true);
    setError(null);
    const payloadTasks: TaskOverrideItem[] = tasks.map((task) => ({
      id: task.id,
      name: task.name,
      label: task.label,
      enabled: task.enabled,
    }));
    try {
      const cliHint = (schemaData?.task_sequence?.cli_instance_hint ?? "").trim();
      const backfillArgs = cliHint
        ? resolveToolExecutionMode(tool) === "gui_observe"
          ? { gui_args: cliHint }
          : { cli_args: cliHint }
        : {};
      const response = await saveToolPresetSequence(tool.id, {
        config_override_enabled: configOverrideEnabled,
        instance_id: selectedInstance,
        sequence_key: selectedSequence,
        tasks: payloadTasks,
        ...backfillArgs,
      });
      if (!response.success) {
        setError(response.error || "保存序列预设失败");
        return;
      }
      await refreshState();
      onSaved?.();
      const enabledCount = payloadTasks.filter((task) => task.enabled).length;
      const hintSuffix = cliHint && configOverrideEnabled
        ? `，并回填启动参数（${cliHint}）`
        : "";
      toast({
        type: "success",
        title: "序列预设已保存",
        description: configOverrideEnabled
          ? `已保存 ${enabledCount}/${payloadTasks.length} 个启用任务（运行前快照，结束后自动还原）${hintSuffix}`
          : "已关闭本卡任务序列覆写，运行将跟随工具本地配置",
      });
    } catch (err: unknown) {
      setError(errorMessage(err, "保存序列预设失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBlackboxSlot = (path: string) => {
    const existing = parseBlackboxPaths(blackboxPathsText);
    const next = existing.includes(path)
      ? existing.filter((item) => item !== path)
      : [...existing, path];
    setBlackboxPathsText(next.join("\n"));
    if (error) setError(null);
  };

  const handleSaveBlackbox = async () => {
    if (!tool || busy) return;
    const relPaths = parseBlackboxPaths(blackboxPathsText);
    if (relPaths.length === 0) {
      setError("请至少勾选一个配置槽位或填写相对配置文件路径（支持换行、逗号或分号分隔）");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await saveToolBlackboxProfile(tool.id, relPaths);
      if (!response.success) {
        setError(response.error || "保存黑盒模板失败");
        return;
      }
      const nextStatus = response.blackbox_status;
      if (nextStatus) {
        setSchemaData((prev) =>
          prev ? { ...prev, blackbox_status: nextStatus } : prev
        );
      }
      setBlackboxPathsText(relPaths.join("\n"));
      await refreshState();
      toast({
        type: "success",
        title: "黑盒模板已保存",
        description: `已只读采集 ${relPaths.length} 个配置文件（不改动磁盘原文件）`,
      });
    } catch (err: unknown) {
      setError(errorMessage(err, "保存黑盒模板失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleClearBlackbox = async () => {
    if (!tool || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await deleteToolBlackboxProfile(tool.id);
      if (!response.success) {
        setError(response.error || "清除黑盒模板失败");
        return;
      }
      setBlackboxPathsText("");
      setSchemaData((prev) =>
        prev ? { ...prev, blackbox_status: [] } : prev
      );
      await refreshState();
      toast({
        type: "success",
        title: "黑盒模板已清除",
        description: "本卡不再使用黑盒配置模板",
      });
    } catch (err: unknown) {
      setError(errorMessage(err, "清除黑盒模板失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreConfirm = async () => {
    if (!tool || !confirmRestore || restoring) return;
    const snapshot = confirmRestore;
    setRestoring(true);
    try {
      const response = await restoreToolConfigSnapshot(
        tool.id,
        snapshot.snapshot_id
      );
      if (!response.success) {
        toast({
          type: "error",
          title: "快照还原失败",
          description: response.error || "无法还原配置快照",
        });
        setConfirmRestore(null);
        return;
      }
      const restored = response.restored_files ?? [];
      await refreshState();
      pendingOverlayRef.current = false;
      preserveTasksRef.current = false;
      setSchemaNonce((n) => n + 1);
      setFileNonce((n) => n + 1);
      setSnapshotsNonce((n) => n + 1);
      toast({
        type: "success",
        title: "配置已回滚恢复",
        description:
          restored.length > 0
            ? `已还原 ${restored.length} 个文件：${restored.join("、")}`
            : `已还原快照 ${snapshot.snapshot_id}`,
      });
      setConfirmRestore(null);
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "快照还原失败",
        description: errorMessage(err, "无法还原配置快照"),
      });
      setConfirmRestore(null);
    } finally {
      setRestoring(false);
    }
  };

  const sequence = schemaData?.task_sequence;
  const sequenceUnsupported = Boolean(
    schemaData &&
      (!schemaData.has_task_sequence || sequence?.supported === false)
  );
  const sequenceNotFound = Boolean(
    sequence && sequence.supported && !sequence.found
  );
  const enabledTaskCount = tasks.filter((task) => task.enabled).length;
  const selectedSlot =
    configSlots.find((slot) => slot.key === selectedSlotKey) ?? null;

  const renderTaskRow = (
    task: ConfigSchemaTask,
    controls: SortableListItemControls
  ) => {
    const taskLabel = task.label || task.name || task.id;
    const orderLabel = String(controls.index + 1).padStart(2, "0");
    const diskInfo = diskTaskInfo.get(task.id);
    const enabledChanged = Boolean(
      diskInfo && diskInfo.enabled !== Boolean(task.enabled)
    );
    const orderChanged = Boolean(
      diskInfo && diskInfo.order !== controls.index
    );
    const hasDiff = !diskInfo || enabledChanged || orderChanged;
    return (
      <div className="flex items-center gap-3 rounded-opt-md bg-surface-1 px-3.5 py-2.5">
        <button
          type="button"
          {...controls.dragHandleProps}
          disabled={controls.disabled}
          title="拖拽排序"
          className="optical-btn-tonal inline-flex h-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-opt-md px-2 active:cursor-grabbing disabled:cursor-not-allowed"
        >
          <GripVertical className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="optical-tabular gab-badge gab-badge-gray gab-badge-sm min-w-[28px] shrink-0 justify-center font-mono">
          {orderLabel}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="min-w-0 truncate text-[13px] font-medium text-ink-primary">
              {taskLabel}
            </p>
            {task.name && task.label && task.name !== task.label ? (
              <code className="gab-badge gab-badge-gray gab-badge-sm shrink-0 font-mono">
                {task.name}
              </code>
            ) : null}
            {!diskInfo ? (
              <span className="gab-badge gab-badge-amber gab-badge-sm shrink-0">
                磁盘未发现
              </span>
            ) : (
              <>
                {enabledChanged ? (
                  <span className="gab-badge gab-badge-amber gab-badge-sm shrink-0">
                    与磁盘不同({diskInfo.enabled ? "开" : "关"})
                  </span>
                ) : null}
                {orderChanged ? (
                  <span className="gab-badge gab-badge-blue gab-badge-sm shrink-0">
                    已覆盖 · 磁盘#{diskInfo.order + 1}
                  </span>
                ) : null}
                {!hasDiff ? (
                  <span className="gab-badge gab-badge-green gab-badge-sm shrink-0">
                    与磁盘一致
                  </span>
                ) : null}
              </>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <p className="truncate font-mono text-xs leading-4 text-ink-muted">
              {task.id}
            </p>
            {task.meta ? (
              <p
                className="min-w-0 truncate text-xs leading-4 text-ink-secondary"
                title={task.meta}
              >
                {task.meta}
              </p>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={task.enabled}
          aria-label={`启用任务 ${taskLabel}`}
          title={task.enabled ? "已启用" : "已禁用"}
          onClick={() => handleToggleTask(task.id)}
          disabled={busy || schemaLoading}
          className="optical-switch shrink-0 disabled:cursor-not-allowed"
        />
      </div>
    );
  };

  const renderSequenceTab = () => (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 rounded-opt-md bg-surface-1 px-3.5 py-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-ink-primary">
            启用本卡非破坏性任务序列覆写
          </p>
          <p className="mt-0.5 text-xs leading-4 text-ink-muted">
            启用后运行本卡前会先对磁盘配置拍照快照，临时应用所选任务序列，并在
            finally 中无损还原原文件；不直接覆写磁盘长期状态。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={configOverrideEnabled}
          aria-label="启用本卡非破坏性任务序列覆写"
          onClick={() => setConfigOverrideEnabled((value) => !value)}
          disabled={busy}
          className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed"
        />
      </div>

      {schemaError ? (
        <p
          role="alert"
          className="rounded-opt-md bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
        >
          {schemaError}
        </p>
      ) : null}

      {!schemaLoading && !schemaError && schemaData && sequenceUnsupported ? (
        <div className="rounded-opt-md bg-surface-1 px-3.5 py-3 text-xs leading-5 text-ink-muted">
          当前适配器（{schemaData.adapter_name || schemaData.adapter_id}
          ）未声明结构化任务序列契约，无法在此编辑任务顺序。你仍可使用「黑盒模板」将关键配置文件纳入运行前快照覆写，或在「配置文件只读」中查看已声明配置槽位。
        </div>
      ) : null}

      {!schemaLoading && !schemaError && sequenceNotFound ? (
        <p
          role="status"
          className="rounded-opt-md bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
        >
          {sequence?.error ||
            "未在工具磁盘配置中定位到任务序列，请确认脚本根目录与适配器绑定是否正确。"}
        </p>
      ) : null}

      {instances.length > 0 || availableSequences.length > 0 ? (
        <div className="flex flex-wrap gap-3">
          {instances.length > 0 ? (
            <div className="min-w-[180px] flex-1">
              <span className="gab-eyebrow">目标实例 (instance_id)</span>
              <OpticalSelect
                options={instanceOptions}
                value={selectedInstance}
                onChange={(value) => {
                  setSelectedInstance(value);
                  if (error) setError(null);
                }}
                ariaLabel="选择目标实例"
                placeholder="跟随工具默认实例"
                disabled={busy || schemaLoading}
                size="md"
                className="mt-1.5 w-full"
                triggerClassName="w-full"
              />
            </div>
          ) : null}
          {availableSequences.length > 0 ? (
            <div className="min-w-[180px] flex-1">
              <span className="gab-eyebrow">任务序列 (sequence_key)</span>
              <OpticalSelect
                options={sequenceOptions}
                value={selectedSequence}
                onChange={(value) => {
                  setSelectedSequence(value);
                  if (error) setError(null);
                }}
                ariaLabel="选择任务序列"
                placeholder="跟随工具默认序列"
                disabled={busy || schemaLoading}
                size="md"
                className="mt-1.5 w-full"
                triggerClassName="w-full"
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {sequence?.source_path ? (
        <p className="text-xs leading-4 text-ink-muted">
          序列来源：
          <span className="break-all font-mono text-ink-secondary">
            {sequence.source_path}
          </span>
        </p>
      ) : null}

      {sequence?.cli_instance_hint ? (
        <p className="text-xs leading-4 text-ink-muted">
          实例启动参数回填：
          <code className="break-all rounded-opt-md bg-surface-1 px-2 py-0.5 font-mono text-xs text-ink-secondary">
            {sequence.cli_instance_hint}
          </code>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="optical-tabular text-xs text-ink-muted">
          已启用 {enabledTaskCount}/{tasks.length}
          {schemaLoading ? " · 探测中…" : ""}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleEnableAll}
            disabled={busy || schemaLoading || tasks.length === 0}
            className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
          >
            全部启用
          </button>
          <button
            type="button"
            onClick={handleDisableAll}
            disabled={busy || schemaLoading || tasks.length === 0}
            className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
          >
            全部禁用
          </button>
          <button
            type="button"
            onClick={refreshSchemaDisk}
            disabled={busy || schemaLoading}
            className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md bg-accent-bg px-2.5 text-xs font-medium text-accent-fg transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-ink-muted"
          >
            <RefreshCw
              className={`h-3 w-3 ${schemaLoading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            从磁盘当前配置同步
          </button>
        </div>
      </div>

      <SortableList<ConfigSchemaTask>
        items={tasks}
        getKey={(t) => t.id}
        onReorder={(next) =>
          setTasks(next.map((task, index) => ({ ...task, order: index })))
        }
        renderItem={renderTaskRow}
        ariaLabel="任务执行顺序"
        className="rounded-opt-md bg-surface-1 p-2"
        allowCardDrag={true}
        disabled={busy || schemaLoading}
        emptyState={
          <div className="rounded-opt-md bg-surface-1 px-3.5 py-5 text-center text-xs leading-5 text-ink-muted">
            {schemaLoading
              ? "正在探测任务序列…"
              : sequenceUnsupported
                ? "当前适配器未声明任务序列契约"
                : "未探测到可编辑的任务序列条目"}
          </div>
        }
      />

      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
          <span
            role={error ? "alert" : undefined}
            className="optical-field-error min-h-[16px] min-w-0 flex-1 text-xs leading-5"
          >
            {error ?? ""}
          </span>
          <button
            type="button"
            onClick={() => void handleSaveSequence()}
            disabled={busy || restoring || schemaLoading}
            className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
          >
            {busy ? "保存中…" : "保存任务序列"}
          </button>
        </div>
      ) : null}
    </div>
  );

  const renderBlackboxTab = () => (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="gab-eyebrow">黑盒模板文件状态</span>
          <span className="optical-tabular gab-badge gab-badge-gray gab-badge-sm font-mono">
            {blackboxStatus.length} 个文件
          </span>
        </div>
        {blackboxStatus.length > 0 ? (
          <div
            className="optical-luma-list mt-2 flex flex-col gap-1.5"
            role="list"
            aria-label="黑盒模板文件状态"
          >
            {blackboxStatus.map((item) => {
              const meta = BLACKBOX_STATUS_META[item.status] ?? {
                label: item.status || "未知状态",
                className: "text-ink-muted",
              };
              return (
                <div
                  key={item.rel_path}
                  role="listitem"
                  className="optical-luma-item flex flex-wrap items-center gap-2 rounded-opt-md bg-surface-1 px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-primary">
                    {item.rel_path}
                  </span>
                  <span className="optical-tabular shrink-0 font-mono text-xs text-ink-muted">
                    {formatBytes(item.size_bytes)}
                  </span>
                  <span
                    className={`gab-badge gab-badge-sm shrink-0 bg-surface-3 ${meta.className}`}
                  >
                    {meta.label}
                  </span>
                  {item.captured_at ? (
                    <span className="optical-tabular shrink-0 font-mono text-xs text-ink-muted">
                      {item.captured_at}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-2 rounded-opt-md bg-surface-1 px-3 py-2.5 text-xs leading-5 text-ink-muted">
            尚未采集黑盒模板。填写下方相对路径后点击「采集/保存黑盒模板」，仅只读捕获磁盘配置文件，不改动原工具文件。
          </p>
        )}
      </div>

      {configSlots.length > 0 ? (
        <div>
          <span className="gab-eyebrow">已声明配置槽位（勾选后可捕获）</span>
          <div
            className="mt-2 flex flex-col gap-1.5"
            role="list"
            aria-label="黑盒模板配置槽位"
          >
            {configSlots.map((slot) => {
              const included = blackboxPathList.includes(slot.path);
              return (
                <label
                  key={slot.key}
                  className={`flex items-center gap-2.5 rounded-opt-md bg-surface-1 px-3 py-2 transition-colors ${
                    slot.exists ? "cursor-pointer hover:bg-surface-hover" : "cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={slot.exists && included}
                    disabled={busy || !slot.exists}
                    onChange={() => handleToggleBlackboxSlot(slot.path)}
                    aria-label={`捕获配置槽位 ${slot.label || slot.key}`}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-accent-fg disabled:cursor-not-allowed"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-ink-primary">
                      {slot.label || slot.key}
                    </span>
                    <span className="block break-all font-mono text-xs leading-4 text-ink-muted">
                      {slot.path}
                    </span>
                  </span>
                  <span
                    className={`gab-badge gab-badge-sm shrink-0 ${
                      slot.exists ? "gab-badge-green" : "gab-badge-gray"
                    }`}
                  >
                    {slot.exists ? "可捕获" : "未找到"}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ) : null}

      <div>
        <label htmlFor={blackboxPathsId} className="gab-eyebrow">
          黑盒模板相对文件路径（支持换行、逗号或分号分隔）
        </label>
        <textarea
          id={blackboxPathsId}
          value={blackboxPathsText}
          onChange={(event) => {
            setBlackboxPathsText(event.target.value);
            if (error) setError(null);
          }}
          disabled={busy}
          rows={5}
          spellCheck={false}
          placeholder={"例如：\nconfig/settings.json\nuser/profile.yaml"}
          className="optical-input mt-1.5 w-full resize-y rounded-opt-md px-3 py-2 font-mono text-xs leading-5 text-ink-primary outline-none disabled:cursor-not-allowed disabled:text-ink-muted"
        />
        <p className="mt-1.5 text-xs leading-4 text-ink-muted">
          自定义路径将自动按换行、逗号或分号拆分、去重并去除首尾空白。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSaveBlackbox()}
          disabled={busy}
          className="optical-btn-primary inline-flex h-8 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
        >
          采集/保存黑盒模板
        </button>
        <button
          type="button"
          onClick={() => void handleClearBlackbox()}
          disabled={busy}
          className="optical-btn-tonal inline-flex h-8 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
        >
          清除黑盒模板
        </button>
      </div>

      <p className="text-xs leading-4 text-ink-muted">
        运行前自动快照当前磁盘配置文件并写入黑盒模板，结束后无损还原；采集模板本身仅只读读取磁盘文件，不修改原工具配置。
      </p>
    </div>
  );

  const handleCopyFileContent = async () => {
    if (!fileData) return;
    const text = formatConfigFileBody(fileData);
    if (!text || text === "（空文件）") {
      toast({
        type: "warning",
        title: "当前配置文件为空",
        description: "没有可复制的文件内容",
      });
      return;
    }
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== "function"
      ) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(text);
      toast({
        type: "success",
        title: "已复制配置文件内容到剪贴板",
        description: fileData.path || selectedSlot?.path || undefined,
      });
    } catch {
      toast({
        type: "warning",
        title: "复制失败，请手动在预览框中选中复制",
      });
    }
  };

  const renderFilesTab = () => (
    <div className="space-y-3">
      {schemaError ? (
        <p
          role="alert"
          className="rounded-opt-md bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
        >
          {schemaError}
        </p>
      ) : null}

      {configSlots.length === 0 ? (
        <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs leading-5 text-ink-muted">
          {schemaLoading
            ? "正在探测配置文件槽位…"
            : "当前适配器未声明可直接预览的配置文件槽位。你仍可使用「黑盒模板」按相对路径只读捕获配置文件。"}
        </div>
      ) : (
        <>
          <div
            role="tablist"
            aria-label="配置文件槽位"
            className="flex flex-wrap gap-1.5"
          >
            {configSlots.map((slot) => {
              const active = slot.key === selectedSlotKey;
              const healthy = slot.exists && slot.valid;
              return (
                <button
                  key={slot.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSelectedSlotKey(slot.key);
                    if (error) setError(null);
                  }}
                  className={`inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed ${
                    active
                      ? "bg-accent-bg text-accent-fg"
                      : "bg-surface-3 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                  }`}
                >
                  <span>{slot.label || slot.key}</span>
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-opt-sm ${
                      healthy ? "bg-status-success" : "bg-status-warning"
                    }`}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 flex-1 text-xs leading-4 text-ink-muted">
              {selectedSlot
                ? `${
                    selectedSlot.exists ? "文件存在" : "文件不存在"
                  }${selectedSlot.valid ? " · 格式有效" : " · 待检查"}${
                    selectedSlot.size_bytes > 0
                      ? ` · ${formatBytes(selectedSlot.size_bytes)}`
                      : ""
                  }`
                : "请选择配置文件槽位"}
            </span>
            <button
              type="button"
              onClick={() => setFileNonce((n) => n + 1)}
              disabled={fileLoading || !selectedSlotKey}
              className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md bg-accent-bg px-2.5 text-xs font-medium text-accent-fg transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-ink-muted"
            >
              <RefreshCw
                className={`h-3 w-3 ${fileLoading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              刷新内容
            </button>
          </div>

          {selectedSlot?.error ? (
            <p className="text-xs leading-4 text-status-warning">
              {selectedSlot.error}
            </p>
          ) : null}

          {fileLoading ? (
            <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs text-ink-muted">
              正在读取配置文件…
            </div>
          ) : fileError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3.5 py-3 text-xs leading-5 text-status-warning"
            >
              {fileError}
            </p>
          ) : fileData ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs text-ink-secondary"
                  title={fileData.path || selectedSlot?.path}
                >
                  {fileData.path || selectedSlot?.path || ""}
                </span>
                <span className="gab-badge gab-badge-blue gab-badge-sm font-mono uppercase">
                  {fileData.format || selectedSlot?.format || "text"}
                </span>
                <span className="gab-badge gab-badge-gray gab-badge-sm">
                  只读预览
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyFileContent()}
                  disabled={fileLoading || !fileData}
                  className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  复制文件内容
                </button>
              </div>
              <OpticalScrollArea
                meltSurface="surface-1"
                className="max-h-[340px] rounded-opt-md bg-surface-1"
                viewportClassName="max-h-[340px]"
              >
                <pre className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5 text-ink-secondary">
                  {formatConfigFileBody(fileData)}
                </pre>
              </OpticalScrollArea>
            </>
          ) : (
            <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs text-ink-muted">
              请选择一个配置文件槽位以只读预览内容。
            </div>
          )}

          <p className="text-xs leading-4 text-ink-muted">
            只读模式：仅解析并展示配置文件内容，不会写入磁盘文件。
          </p>
        </>
      )}
    </div>
  );

  const renderSnapshotsTab = () => (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-4 text-ink-muted">
          运行前临时覆写会自动创建快照并在结束后还原；你也可以手动回滚到任意历史快照。
        </p>
        <button
          type="button"
          onClick={() => setSnapshotsNonce((n) => n + 1)}
          disabled={snapshotsLoading}
          className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md bg-accent-bg px-2.5 text-xs font-medium text-accent-fg transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-ink-muted"
        >
          <RefreshCw
            className={`h-3 w-3 ${snapshotsLoading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          刷新快照
        </button>
      </div>

      {snapshotsError ? (
        <p
          role="alert"
          className="rounded-opt-md bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
        >
          {snapshotsError}
        </p>
      ) : null}

      {snapshotsLoading && snapshots.length === 0 ? (
        <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs text-ink-muted">
          正在读取配置快照…
        </div>
      ) : snapshots.length === 0 ? (
        <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs leading-5 text-ink-muted">
          暂无配置快照记录。启用任务序列覆写或黑盒模板运行后，会在覆写前自动生成快照。
        </div>
      ) : (
        <div
          className="optical-luma-list flex flex-col gap-1.5"
          role="list"
          aria-label="配置快照列表"
        >
          {snapshots.map((snapshot) => (
            <div
              key={snapshot.snapshot_id}
              role="listitem"
              className="optical-luma-item flex flex-wrap items-center gap-2.5 rounded-opt-md bg-surface-1 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="gab-badge gab-badge-blue gab-badge-sm">
                    {snapshotKindLabel(snapshot.kind)}
                  </span>
                  <span className="optical-tabular font-mono text-xs text-ink-primary">
                    {snapshot.created_at || "未知时间"}
                  </span>
                  <span className="optical-tabular gab-badge gab-badge-gray gab-badge-sm font-mono">
                    {snapshot.files.length} 个文件
                  </span>
                  <span className="optical-tabular font-mono text-xs text-ink-muted">
                    {snapshot.snapshot_id}
                  </span>
                </div>
                <p className="mt-1 break-words text-xs leading-4 text-ink-secondary">
                  {snapshot.note || "无备注"}
                </p>
                {snapshot.files.length > 0 ? (
                  <p className="mt-0.5 break-all font-mono text-xs leading-4 text-ink-muted">
                    {snapshot.files.join(" · ")}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setConfirmRestore(snapshot)}
                disabled={busy || restoring}
                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
              >
                回滚恢复
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div
      aria-busy={busy || restoring || undefined}
      data-tool-config-busy={busy || restoring ? "true" : undefined}
      className={`flex min-h-0 flex-col gap-4 ${embedded ? "" : "min-h-full"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <div
          role="tablist"
          aria-label="工具配置分区"
          className="flex flex-wrap items-center gap-1.5"
        >
          {TAB_OPTIONS.map((tab) => {
            const active = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.value);
                  setError(null);
                }}
                className={`relative inline-flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-3 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:shadow-[var(--gab-focus-ring)] ${
                  active
                    ? "bg-accent-bg font-semibold text-accent-fg"
                    : "font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {adapter ? (
          <span className="gab-badge gab-badge-blue gab-badge-sm shrink-0">
            {adapter.name || adapter.adapter_id}
          </span>
        ) : null}
      </div>

      {schemaData?.process_active ? (
        <div
          role="status"
          className="inline-flex w-fit max-w-full items-start gap-1.5 rounded-opt-md bg-surface-1 px-2.5 py-1 text-xs leading-4 text-status-warning"
        >
          <ShieldAlert
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span>
            工具进程运行中：仅可只读查看，禁止直接覆写磁盘文件
          </span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        {activeTab === "sequence"
          ? renderSequenceTab()
          : activeTab === "blackbox"
            ? renderBlackboxTab()
            : activeTab === "files"
              ? renderFilesTab()
              : renderSnapshotsTab()}
      </div>

      {embedded && activeTab !== "sequence" && error ? (
        <p
          role="alert"
          className="rounded-opt-md bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-danger"
        >
          {error}
        </p>
      ) : null}

      {!embedded ? (
        <div className="sticky bottom-0 z-10 -mx-5 -mb-4 mt-auto flex shrink-0 flex-wrap items-center justify-between gap-2 bg-surface-2 px-5 py-3.5">
          <span
            className="optical-field-error min-h-[16px] min-w-0 flex-1 text-xs leading-4"
            role={error ? "alert" : undefined}
          >
            {error ?? ""}
          </span>
          {activeTab === "sequence" ? (
            <button
              type="button"
              onClick={() => void handleSaveSequence()}
              disabled={busy || restoring || schemaLoading}
              className="optical-btn-primary inline-flex h-8 min-w-[112px] shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
            >
              {busy ? "保存中…" : "保存序列预设"}
            </button>
          ) : null}
        </div>
      ) : null}

      {confirmRestore ? (
        <ConfirmDialog
          open
          title="还原配置备份快照"
          description={
            <>
              确定将工具{" "}
              <span className="font-medium text-ink-primary">
                {tool.name || tool.id}
              </span>{" "}
              的本地配置文件回滚至快照{" "}
              <span className="font-mono">{confirmRestore.snapshot_id}</span>{" "}
              吗？此操作会覆写磁盘上的源配置文件。
            </>
          }
          details={[
            `快照时间：${confirmRestore.created_at || "未知"}`,
            `备注：${confirmRestore.note || "无"}`,
            `涉及文件：${confirmRestore.files.length} 个`,
          ]}
          confirmLabel="确认还原"
          cancelLabel="取消"
          tone="warning"
          busy={restoring}
          onConfirm={() => void handleRestoreConfirm()}
          onCancel={() => {
            if (!restoring) setConfirmRestore(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Non-destructive running config, task sequence preset, blackbox profile,
 * read-only config file preview and config snapshot restore modal.
 * Rendered as a body portal pair: frosted Z3.5 backdrop +
 * `.optical-dialog-layer` wrapping a borderless Z2 `bg-surface-2` surface.
 */
export function ToolConfigModal({
  open,
  tool,
  onClose,
  adapter = null,
}: ToolConfigModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;

  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  // Escape-to-close (nested ConfirmDialog handles its own Escape first).
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (
        document.querySelectorAll('[role="dialog"][aria-modal="true"]').length >
        1
      ) {
        return;
      }
      if (dialogRef.current?.querySelector('[data-tool-config-busy="true"]')) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleClose = () => {
    onClose();
  };

  const handleBackdropClick = () => {
    handleClose();
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        className="optical-dialog-layer items-center justify-center p-4"
        data-open="true"
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="gab-modal-enter flex max-h-[min(86dvh,760px)] w-[min(920px,94vw)] flex-col overflow-hidden rounded-opt-xl bg-surface-2 shadow-[var(--gab-shadow-modal)] outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <div className="flex shrink-0 flex-col bg-surface-2 px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="gab-eyebrow">SANDBOX PRESET · 非破坏性配置</p>
                <h2
                  id={titleId}
                  className="mt-1 truncate text-base font-medium text-ink-primary"
                >
                  {tool ? tool.name || tool.id : "工具运行配置"}
                </h2>
                <p className="mt-1 text-xs leading-5 text-ink-muted">
                  非破坏性运行预设与配置快照
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="关闭弹窗"
                title="关闭"
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <OpticalScrollArea
            className="min-h-0 flex-1"
            viewportClassName="h-full px-5 py-4"
            meltSurface="surface-2"
          >
            {tool ? (
              <ToolConfigPanel
                tool={tool}
                adapter={adapter}
                embedded={false}
              />
            ) : (
              <div className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs leading-5 text-ink-muted">
                请先选择一张脚本卡片，再查看或编辑非破坏性运行预设与配置快照。
              </div>
            )}
          </OpticalScrollArea>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ToolConfigModal;
