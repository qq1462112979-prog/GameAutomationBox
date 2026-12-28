import {
  AlertTriangle,
  Copy,
  FileCode2,
  GripVertical,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteProcessBlackboxProfile,
  getProcessConfigFile,
  getProcessConfigSchema,
  getProcessConfigSnapshots,
  restoreProcessConfigSnapshot,
  saveProcess,
  saveProcessBlackboxProfile,
  saveProcessPresetSequence,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  ConfigSchemaBlackboxStatus,
  ConfigSchemaSlot,
  ConfigSchemaTask,
  ConfigSnapshotItem,
  ProcessConfig,
  ResolvedProcess,
  TaskOverrideItem,
  ToolConfigFileResponse,
  ToolConfigSchemaData,
} from "../../api/types.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import {
  useAutoSave,
  type AutoSaveStatus,
} from "../../hooks/useAutoSave.js";
import { configStore } from "../../store/configStore.js";
import {
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import { useConfirm } from "../overlay/ConfirmProvider.js";
import { ModalShell } from "../overlay/ModalShell.js";
import { useToast } from "../overlay/ToastProvider.js";
import {
  Field,
  InlinePairGrid,
  OpticalToggle,
  SectionGroup,
} from "../ui/FormPrimitives.js";
import { GabBadge } from "../ui/GabBadge.js";
import { GabButton } from "../ui/GabButton.js";
import { GabTabs, type GabTabItem } from "../ui/GabTabs.js";
import { OpticalInput } from "../ui/index.js";
import type { CliArgsRecommendation } from "./CliArgsCombobox.js";

/* ============================================================================
 * Helpers
 * ============================================================================ */

function normalizeRelPath(raw: string): string {
  return (raw || "").trim().replace(/\\/g, "/");
}

function normalizePathKey(raw: string): string {
  return normalizeRelPath(raw).toLowerCase();
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function pickProcessConfig(
  process: ProcessConfig | ResolvedProcess
): Partial<ProcessConfig> & Pick<ProcessConfig, "tool_id" | "name"> {
  return {
    id: process.id,
    tool_id: process.tool_id,
    name: process.name,
    enabled: process.enabled,
    execution_mode_override: process.execution_mode_override,
    cli_args: process.cli_args,
    gui_args: process.gui_args,
    external_log_path: process.external_log_path,
    emulator_index_override: process.emulator_index_override,
    process_policy_override: process.process_policy_override,
    policy_custom_config_override: process.policy_custom_config_override,
    window_control_override: process.window_control_override,
    config_override_enabled: process.config_override_enabled,
    config_override_mode: process.config_override_mode,
    config_sequence_key: process.config_sequence_key,
    config_instance_id: process.config_instance_id,
    task_overrides: process.task_overrides,
    blackbox_profile_files: process.blackbox_profile_files,
    watchdog: process.watchdog,
    notes: process.notes,
    last_run_time: process.last_run_time,
    last_status: process.last_status,
  };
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
      // Fall through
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

function auxiliaryStatusMeta(
  statusItem: ConfigSchemaBlackboxStatus | null,
  slot: ConfigSchemaSlot | null
): {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
  isModified: boolean;
} {
  if (statusItem) {
    switch (statusItem.status) {
      case "matched":
        return {
          label: `已采集 · ${formatBytes(statusItem.size_bytes)}`,
          tone: "success",
          isModified: false,
        };
      case "modified":
        return {
          label: "与源文件不同",
          tone: "warning",
          isModified: true,
        };
      case "missing":
        return {
          label: "磁盘文件缺失",
          tone: "danger",
          isModified: true,
        };
      case "invalid_path":
        return {
          label: "路径不合法",
          tone: "danger",
          isModified: false,
        };
      case "no_root":
        return {
          label: "未绑定根目录",
          tone: "neutral",
          isModified: false,
        };
      case "error":
        return {
          label: "校验异常",
          tone: "danger",
          isModified: false,
        };
      default:
        return {
          label: statusItem.status || "已采集",
          tone: "neutral",
          isModified: false,
        };
    }
  }
  if (slot) {
    if (slot.exists) {
      return {
        label: `未接管 · ${formatBytes(slot.size_bytes)}`,
        tone: "neutral",
        isModified: false,
      };
    }
    return {
      label: "文件未找到",
      tone: "neutral",
      isModified: false,
    };
  }
  return {
    label: "未接管",
    tone: "neutral",
    isModified: false,
  };
}

interface PreviewTarget {
  path: string;
  label?: string;
  siblings?: Array<{ path: string; label: string }>;
}

function FileSourceLink({
  path,
  title,
  onClick,
}: {
  path: string;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title || `点击在玻璃悬窗中预览源文件：${path}`}
      className="group inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-full bg-surface-1 px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
    >
      <FileCode2
        className="h-3 w-3 shrink-0 text-ink-muted transition-colors group-hover:text-ink-primary"
        aria-hidden="true"
      />
      <span className="truncate">{path}</span>
    </button>
  );
}

/* ============================================================================
 * Main Converged Component
 * ============================================================================ */

export interface ProcessTaskConfigSectionProps {
  tool: ResolvedProcess;
  adapter: AdapterSummaryItem | null;
  currentCliArgs?: string;
  disabled?: boolean;
  onApplyCliHint?: (hint: string) => void;
  onRecommendedCliChange?: (rec: CliArgsRecommendation | null) => void;
  onSaveStatusChange?: (status: AutoSaveStatus, error: string | null) => void;
  onSyncedTool: (updated?: ProcessConfig) => void;
}

export function ProcessTaskConfigSection({
  tool,
  adapter,
  currentCliArgs = "",
  disabled = false,
  onApplyCliHint,
  onRecommendedCliChange,
  onSaveStatusChange,
  onSyncedTool,
}: ProcessTaskConfigSectionProps) {
  const toast = useToast();
  const confirm = useConfirm();

  const [overrideEnabled, setOverrideEnabled] = useState<boolean>(() =>
    Boolean(tool.config_override_enabled)
  );
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaData, setSchemaData] = useState<ToolConfigSchemaData | null>(
    null
  );
  const [selectedInstance, setSelectedInstance] = useState(
    tool.config_instance_id ?? ""
  );
  const [selectedSequence, setSelectedSequence] = useState(
    tool.config_sequence_key ?? ""
  );
  const [tasks, setTasks] = useState<ConfigSchemaTask[]>([]);
  const [diskTasks, setDiskTasks] = useState<ConfigSchemaTask[]>([]);

  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customPathInput, setCustomPathInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Glass source-file preview modal state
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [previewActivePath, setPreviewActivePath] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewContent, setPreviewContent] =
    useState<ToolConfigFileResponse | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);

  // Disaster-recovery snapshots modal state
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<ConfigSnapshotItem[]>([]);
  const [snapshotsNonce, setSnapshotsNonce] = useState(0);

  const [schemaNonce, setSchemaNonce] = useState(0);

  const pendingOverlayRef = useRef(true);
  const forceResetToDiskOnLoadRef = useRef(false);
  const instanceToastPendingRef = useRef(false);
  const currentCliArgsRef = useRef(currentCliArgs);
  currentCliArgsRef.current = currentCliArgs;
  const onApplyCliHintRef = useRef(onApplyCliHint);
  onApplyCliHintRef.current = onApplyCliHint;
  const onRecommendedCliChangeRef = useRef(onRecommendedCliChange);
  onRecommendedCliChangeRef.current = onRecommendedCliChange;
  const savedOverridesRef = useRef<TaskOverrideItem[]>(
    tool.task_overrides ?? []
  );
  savedOverridesRef.current = tool.task_overrides ?? [];

  const toggleSeqRef = useRef(0);
  const pendingEnabledRef = useRef<boolean | null>(null);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  // Reset per-process local state when switching processes
  useEffect(() => {
    pendingEnabledRef.current = null;
    toggleSeqRef.current += 1;
    pendingOverlayRef.current = true;
    forceResetToDiskOnLoadRef.current = false;
    instanceToastPendingRef.current = false;
    setOverrideEnabled(Boolean(tool.config_override_enabled));
    setSelectedInstance(tool.config_instance_id ?? "");
    setSelectedSequence(tool.config_sequence_key ?? "");
    setTasks([]);
    setDiskTasks([]);
    setSchemaData(null);
    setSchemaError(null);
    setError(null);
    setPreviewTarget(null);
    setPreviewActivePath("");
    setPreviewContent(null);
    setPreviewError(null);
    setShowCustomInput(false);
    setCustomPathInput("");
    setSnapshotsOpen(false);
    setSnapshots([]);
    setSnapshotsError(null);
  }, [tool.id]);

  // Keep overrideEnabled synced with external store updates unless a toggle is in flight
  useEffect(() => {
    if (pendingEnabledRef.current !== null) return;
    setOverrideEnabled(Boolean(tool.config_override_enabled));
  }, [tool.config_override_enabled]);

  // Build task sequence save payload — NEVER touches cli_args / gui_args!
  const buildSequencePayload = useCallback(
    (
      overrides?: Partial<{
        configOverrideEnabled: boolean;
        tasks: ConfigSchemaTask[];
        instance: string;
        sequence: string;
      }>
    ) => {
      const nextEnabled = overrides?.configOverrideEnabled ?? overrideEnabled;
      const nextTasks = overrides?.tasks ?? tasksRef.current;
      const nextInstance = overrides?.instance ?? selectedInstance;
      const nextSequence = overrides?.sequence ?? selectedSequence;
      const payloadTasks: TaskOverrideItem[] = nextTasks.map((task) => ({
        id: task.id,
        name: task.name,
        label: task.label,
        enabled: task.enabled,
      }));
      return {
        config_override_enabled: nextEnabled,
        instance_id: nextInstance,
        sequence_key: nextSequence,
        tasks: payloadTasks,
      };
    },
    [overrideEnabled, selectedInstance, selectedSequence]
  );

  const {
    status: sequenceSaveStatus,
    errorMessage: sequenceSaveError,
    schedule: scheduleSequenceSave,
    flushPending: flushSequenceSave,
    cancel: cancelSequenceSave,
  } = useAutoSave<ReturnType<typeof buildSequencePayload>>({
    debounceMs: 450,
    save: async (payload, ctx) => {
      const response = await saveProcessPresetSequence(tool.id, payload);
      if (!response.success) {
        throw new Error(response.error || "保存任务序列预设失败");
      }
      if (response.process) {
        configStore.patchProcessMetadata(tool.id, response.process);
        if (ctx.isLatest()) {
          onSyncedTool(response.process);
        }
      }
      if (ctx.isLatest()) {
        setError(null);
      }
    },
    onError: (err) => {
      const msg = describeError(err, "保存任务序列预设失败");
      setError(msg);
      toast.push({
        tone: "error",
        title: "任务配置自动保存失败",
        description: msg,
      });
    },
  });

  useEffect(() => {
    onSaveStatusChange?.(sequenceSaveStatus, sequenceSaveError);
  }, [onSaveStatusChange, sequenceSaveError, sequenceSaveStatus]);

  useEffect(() => {
    return () => {
      void flushSequenceSave();
    };
  }, [tool.id, flushSequenceSave]);

  const commitTasks = useCallback(
    (updater: (prev: ConfigSchemaTask[]) => ConfigSchemaTask[]) => {
      const next = updater(tasksRef.current);
      tasksRef.current = next;
      setTasks(next);
      setError(null);
      scheduleSequenceSave(buildSequencePayload({ tasks: next }));
    },
    [buildSequencePayload, scheduleSequenceSave]
  );

  const persistInstanceOrSequence = useCallback(
    async (nextInstance: string, nextSequence: string) => {
      cancelSequenceSave();
      setError(null);
      try {
        const response = await saveProcess({
          ...pickProcessConfig(tool),
          config_override_enabled: overrideEnabled,
          config_override_mode: "sequence",
          config_instance_id: nextInstance,
          config_sequence_key: nextSequence,
        });
        if (!response || response.success === false) {
          const msg = response?.error || "保存实例/任务组选择失败";
          setError(msg);
          toast.push({
            tone: "error",
            title: "保存实例/任务组失败",
            description: msg,
          });
          return;
        }
        if (response.process) {
          configStore.patchProcessMetadata(tool.id, response.process);
          onSyncedTool(response.process);
        }
      } catch (err: unknown) {
        const msg = describeError(err, "保存实例/任务组选择失败");
        setError(msg);
        toast.push({
          tone: "error",
          title: "保存实例/任务组失败",
          description: msg,
        });
      }
    },
    [cancelSequenceSave, onSyncedTool, overrideEnabled, toast, tool]
  );

  // Probe adapter config schema + disk tasks + blackbox diff status
  useEffect(() => {
    let cancelled = false;
    setSchemaLoading(true);
    setSchemaError(null);
    getProcessConfigSchema(tool.id, {
      instance_id: selectedInstance || undefined,
      sequence_key: selectedSequence || undefined,
    })
      .then((response) => {
        if (cancelled) return;
        if (!response.success || !response.data) {
          setSchemaError(response.error || "探测工具配置文件失败");
          setSchemaData(null);
          setTasks([]);
          setDiskTasks([]);
          onRecommendedCliChangeRef.current?.(null);
          return;
        }
        const data = response.data;
        setSchemaData(data);

        const seq = data.task_sequence;
        const resolvedInst = seq?.instance_id ?? "";
        const resolvedSeq = seq?.sequence_key ?? "";
        if (resolvedInst && !selectedInstance) {
          setSelectedInstance(resolvedInst);
        }
        if (resolvedSeq && !selectedSequence) {
          setSelectedSequence(resolvedSeq);
        }

        // Report recommended CLI args to 01 CliArgsCombobox
        const cliHint = (seq?.cli_instance_hint ?? "").trim();
        if (cliHint) {
          const instLabel = (seq?.instance_label || resolvedInst || "").trim();
          onRecommendedCliChangeRef.current?.({
            args: cliHint,
            label: instLabel
              ? `当前实例推荐 · ${instLabel}`
              : "当前实例推荐参数",
            description: `应用运行实例推荐参数：${cliHint}`,
          });

          // If user just switched instance and 01 args differ, show interactive action toast
          if (instanceToastPendingRef.current) {
            instanceToastPendingRef.current = false;
            const existingCli = (currentCliArgsRef.current ?? "").trim();
            if (existingCli !== cliHint && onApplyCliHintRef.current) {
              const applyFn = onApplyCliHintRef.current;
              toast.push({
                tone: "info",
                title: `实例「${instLabel || resolvedInst}」推荐参数`,
                description: cliHint,
                durationMs: 7000,
                action: {
                  label: "一键填入",
                  onClick: () => applyFn(cliHint),
                },
              });
            }
          }
        } else {
          instanceToastPendingRef.current = false;
          onRecommendedCliChangeRef.current?.(null);
        }

        const liveTasks = (seq?.tasks ?? []).map((task, idx) => ({
          ...task,
          order: task.order ?? idx,
        }));
        setDiskTasks(liveTasks);

        if (forceResetToDiskOnLoadRef.current) {
          forceResetToDiskOnLoadRef.current = false;
          pendingOverlayRef.current = false;
          setTasks(liveTasks);
          tasksRef.current = liveTasks;
          if (overrideEnabled && liveTasks.length > 0) {
            scheduleSequenceSave(
              buildSequencePayload({
                configOverrideEnabled: true,
                tasks: liveTasks,
                instance: resolvedInst || selectedInstance,
                sequence: resolvedSeq || selectedSequence,
              })
            );
          }
        } else if (
          pendingOverlayRef.current &&
          savedOverridesRef.current.length > 0
        ) {
          pendingOverlayRef.current = false;
          setTasks(applyTaskOverrides(liveTasks, savedOverridesRef.current));
        } else {
          pendingOverlayRef.current = false;
          setTasks(liveTasks);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        instanceToastPendingRef.current = false;
        setSchemaError(describeError(err, "探测工具配置文件失败"));
        setSchemaData(null);
        setTasks([]);
        setDiskTasks([]);
        onRecommendedCliChangeRef.current?.(null);
      })
      .finally(() => {
        if (!cancelled) setSchemaLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    tool.id,
    selectedInstance,
    selectedSequence,
    schemaNonce,
    // Deliberately omit overrideEnabled/buildSequencePayload/scheduleSequenceSave from deps
    // so toggling does not re-probe disk unnecessarily.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  // Cleanup 01 recommended CLI args when unmounting
  useEffect(() => {
    return () => {
      onRecommendedCliChangeRef.current?.(null);
    };
  }, []);

  // Load disaster-recovery snapshots silently to decide whether header icon should appear
  useEffect(() => {
    let cancelled = false;
    setSnapshotsLoading(true);
    setSnapshotsError(null);
    getProcessConfigSnapshots(tool.id)
      .then((response) => {
        if (cancelled) return;
        if (!response.success) {
          setSnapshotsError("加载配置快照失败");
          setSnapshots([]);
          return;
        }
        setSnapshots(response.snapshots ?? []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSnapshotsError(describeError(err, "加载配置快照失败"));
        setSnapshots([]);
      })
      .finally(() => {
        if (!cancelled) setSnapshotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tool.id, snapshotsNonce]);

  // Load raw file content when Glass Document Preview Modal is open
  useEffect(() => {
    if (!previewTarget || !previewActivePath) return;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    getProcessConfigFile(tool.id, { path: previewActivePath })
      .then((response) => {
        if (cancelled) return;
        if (!response.success) {
          setPreviewError(response.error || "读取配置文件失败");
          setPreviewContent(null);
          return;
        }
        setPreviewContent(response);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPreviewError(describeError(err, "读取配置文件失败"));
        setPreviewContent(null);
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewTarget, previewActivePath, previewNonce, tool.id]);

  // Derived metadata
  const sequence = schemaData?.task_sequence ?? null;
  const instances = sequence?.instances ?? [];
  const availableSequences = sequence?.available_sequences ?? [];
  const configSlots = schemaData?.config_files ?? [];
  const blackboxStatus = schemaData?.blackbox_status ?? [];

  const sequenceUnsupported = Boolean(
    (adapter && adapter.has_task_sequence === false) ||
      (schemaData &&
        (!schemaData.has_task_sequence || sequence?.supported === false))
  );
  const sequenceNotFound = Boolean(
    sequence && sequence.supported && !sequence.found
  );

  // Classify disk files into: (1) sequence-managed, (2) read-only label dictionaries, (3) auxiliary files
  const managedSequencePathKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!sequenceUnsupported && sequence) {
      if (sequence.source_path) keys.add(normalizePathKey(sequence.source_path));
      if (sequence.index_path) keys.add(normalizePathKey(sequence.index_path));
    }
    return keys;
  }, [sequence, sequenceUnsupported]);

  const labelSourcePathKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const raw of sequence?.label_source_paths ?? []) {
      const k = normalizePathKey(raw);
      if (k) keys.add(k);
    }
    return keys;
  }, [sequence]);

  const capturedPaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const item of blackboxStatus) {
      const rel = normalizeRelPath(item.rel_path);
      const key = rel.toLowerCase();
      if (!rel || seen.has(key)) continue;
      if (managedSequencePathKeys.has(key) || labelSourcePathKeys.has(key)) {
        continue;
      }
      seen.add(key);
      paths.push(rel);
    }
    return paths;
  }, [blackboxStatus, labelSourcePathKeys, managedSequencePathKeys]);

  const auxiliaryRows = useMemo(() => {
    const seen = new Set<string>();
    const rows: Array<{
      path: string;
      label: string;
      hasLabel: boolean;
      slot: ConfigSchemaSlot | null;
      statusItem: ConfigSchemaBlackboxStatus | null;
      captured: boolean;
      canCapture: boolean;
    }> = [];

    const pushRow = (rawPath: string) => {
      const path = normalizeRelPath(rawPath);
      const key = path.toLowerCase();
      if (!path || seen.has(key)) return;
      if (managedSequencePathKeys.has(key) || labelSourcePathKeys.has(key)) {
        return;
      }
      seen.add(key);
      const slot =
        configSlots.find((s) => normalizePathKey(s.path) === key) ?? null;
      const statusItem =
        blackboxStatus.find((b) => normalizePathKey(b.rel_path) === key) ??
        null;
      const label = slot?.label || path;
      rows.push({
        path,
        label,
        hasLabel: Boolean(slot && slot.label && slot.label !== path),
        slot,
        statusItem,
        captured: Boolean(statusItem),
        canCapture: !slot || slot.exists || Boolean(statusItem),
      });
    };

    configSlots.forEach((slot) => pushRow(slot.path));
    blackboxStatus.forEach((item) => pushRow(item.rel_path));
    return rows;
  }, [
    blackboxStatus,
    configSlots,
    labelSourcePathKeys,
    managedSequencePathKeys,
  ]);

  const diskTaskIndex = useMemo(() => {
    const map = new Map<string, { task: ConfigSchemaTask; index: number }>();
    diskTasks.forEach((task, index) => {
      map.set(task.id, { task, index });
    });
    return map;
  }, [diskTasks]);

  const hasTaskDivergence = useMemo(() => {
    if (tasks.length !== diskTasks.length) return tasks.length > 0;
    for (let i = 0; i < tasks.length; i += 1) {
      const t = tasks[i];
      const d = diskTasks[i];
      if (!t || !d || t.id !== d.id || Boolean(t.enabled) !== Boolean(d.enabled)) {
        return true;
      }
    }
    return false;
  }, [diskTasks, tasks]);

  const modifiedAuxiliaryCount = useMemo(
    () =>
      auxiliaryRows.filter((row) => row.statusItem?.status === "modified")
        .length,
    [auxiliaryRows]
  );

  const enabledTaskCount = tasks.filter((task) => task.enabled).length;

  const instanceOptions = useMemo<OpticalSelectOption<string>[]>(
    () =>
      instances.map((inst) => ({
        value: inst.id,
        label: `${inst.label || inst.id}${inst.active ? " · 当前激活" : ""}`,
      })),
    [instances]
  );

  const sequenceOptions = useMemo<OpticalSelectOption<string>[]>(
    () =>
      availableSequences.map((seq) => ({
        value: seq.key,
        label: seq.label || seq.key,
      })),
    [availableSequences]
  );

  const openFilePreview = useCallback(
    (
      path: string,
      label?: string,
      siblings?: Array<{ path: string; label: string }>
    ) => {
      const clean = normalizeRelPath(path);
      if (!clean) return;
      setPreviewTarget({ path: clean, label, siblings });
      setPreviewActivePath(clean);
      setPreviewError(null);
      setPreviewContent(null);
    },
    []
  );

  const openSequenceSourcePreview = useCallback(() => {
    const sourcePath = normalizeRelPath(sequence?.source_path ?? "");
    if (!sourcePath) return;
    const siblings: Array<{ path: string; label: string }> = [
      { path: sourcePath, label: "任务序列主配置" },
    ];
    for (const raw of sequence?.label_source_paths ?? []) {
      const lp = normalizeRelPath(raw);
      if (lp && normalizePathKey(lp) !== normalizePathKey(sourcePath)) {
        const slot = configSlots.find(
          (s) => normalizePathKey(s.path) === normalizePathKey(lp)
        );
        siblings.push({
          path: lp,
          label: `${slot?.label || "标签字典"}（只读）`,
        });
      }
    }
    openFilePreview(
      sourcePath,
      "任务序列主配置",
      siblings.length > 1 ? siblings : undefined
    );
  }, [configSlots, openFilePreview, sequence]);

  // Master toggle in section header (aligned with 03 / Watchdog)
  const handleToggleMaster = async (nextEnabled: boolean) => {
    if (disabled || busy) return;
    cancelSequenceSave();
    const prev = overrideEnabled;
    const requestId = toggleSeqRef.current + 1;
    toggleSeqRef.current = requestId;
    pendingEnabledRef.current = nextEnabled;
    setOverrideEnabled(nextEnabled);
    setError(null);

    try {
      const targetMode = sequenceUnsupported ? "blackbox" : "sequence";
      const response = await saveProcess({
        ...pickProcessConfig(tool),
        config_override_enabled: nextEnabled,
        config_override_mode: nextEnabled
          ? targetMode
          : (tool.config_override_mode ?? targetMode),
      });
      if (requestId !== toggleSeqRef.current) return;
      pendingEnabledRef.current = null;
      if (!response || response.success === false) {
        const msg = response?.error || "切换内部任务配置开关失败";
        setOverrideEnabled(prev);
        setError(msg);
        toast.push({
          tone: "error",
          title: "切换内部任务配置失败",
          description: msg,
        });
        return;
      }
      if (response.process) {
        configStore.patchProcessMetadata(tool.id, response.process);
        onSyncedTool(response.process);
      }
    } catch (err: unknown) {
      if (requestId !== toggleSeqRef.current) return;
      pendingEnabledRef.current = null;
      setOverrideEnabled(prev);
      const msg = describeError(err, "切换内部任务配置开关失败");
      setError(msg);
      toast.push({
        tone: "error",
        title: "切换内部任务配置失败",
        description: msg,
      });
    }
  };

  // Toggle a single auxiliary file on/off (one-way capture into GAB, or remove from GAB)
  const updateAuxiliaryPaths = useCallback(
    async (nextPaths: string[], successMessage?: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        if (nextPaths.length === 0) {
          const response = await deleteProcessBlackboxProfile(tool.id);
          if (!response.success) {
            setError(response.error || "取消附属配置接管失败");
            return;
          }
          setSchemaData((prev) =>
            prev ? { ...prev, blackbox_status: [] } : prev
          );
          if (response.process) {
            configStore.patchProcessMetadata(tool.id, response.process);
            onSyncedTool(response.process);
          }
          if (successMessage) {
            toast.push({ tone: "success", title: successMessage });
          }
          return;
        }

        const response = await saveProcessBlackboxProfile(tool.id, nextPaths, {
          auxiliary: !sequenceUnsupported,
        });
        if (!response.success) {
          setError(response.error || "采集附属配置文件失败");
          toast.push({
            tone: "error",
            title: "采集附属配置文件失败",
            description: response.error || "请确认文件路径存在且位于工具目录内",
          });
          return;
        }
        if (response.blackbox_status) {
          setSchemaData((prev) =>
            prev
              ? { ...prev, blackbox_status: response.blackbox_status ?? [] }
              : prev
          );
        }
        if (response.process) {
          configStore.patchProcessMetadata(tool.id, response.process);
          onSyncedTool(response.process);
        }
        if (successMessage) {
          toast.push({ tone: "success", title: successMessage });
        }
      } catch (err: unknown) {
        const msg = describeError(err, "更新附属配置失败");
        setError(msg);
        toast.push({
          tone: "error",
          title: "更新附属配置失败",
          description: msg,
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, onSyncedTool, sequenceUnsupported, toast, tool.id]
  );

  const handleToggleAuxiliaryFile = async (relPath: string, checked: boolean) => {
    const clean = normalizeRelPath(relPath);
    const key = clean.toLowerCase();
    const next = checked
      ? Array.from(new Set([...capturedPaths, clean]))
      : capturedPaths.filter((p) => normalizePathKey(p) !== key);
    await updateAuxiliaryPaths(
      next,
      checked ? `已采集附属配置：${clean}` : `已取消接管：${clean}`
    );
  };

  const handleAddCustomPath = async () => {
    const clean = normalizeRelPath(customPathInput);
    if (!clean) return;
    if (managedSequencePathKeys.has(clean.toLowerCase())) {
      toast.push({
        tone: "warning",
        title: "该文件已由上方任务列表精准接管",
        description: "任务序列主文件无需重复作为整文件黑盒采集",
      });
      return;
    }
    if (labelSourcePathKeys.has(clean.toLowerCase())) {
      toast.push({
        tone: "warning",
        title: "该文件为只读标签字典",
        description: "标签字典仅用于翻译任务名称，不参与运行时覆写",
      });
      return;
    }
    const next = Array.from(new Set([...capturedPaths, clean]));
    await updateAuxiliaryPaths(next, `已添加并采集：${clean}`);
    setCustomPathInput("");
    setShowCustomInput(false);
  };

  // Single converged "同步磁盘" action: one-way read from disk -> overwrite GAB saved preset
  const executeSyncFromDisk = async () => {
    cancelSequenceSave();
    setError(null);
    setBusy(true);
    try {
      // 1. Re-capture all currently opted-in auxiliary files one-way from disk
      if (capturedPaths.length > 0) {
        const capRes = await saveProcessBlackboxProfile(tool.id, capturedPaths, {
          auxiliary: !sequenceUnsupported,
        });
        if (capRes.success) {
          if (capRes.blackbox_status) {
            setSchemaData((prev) =>
              prev
                ? { ...prev, blackbox_status: capRes.blackbox_status ?? [] }
                : prev
            );
          }
          if (capRes.process) {
            configStore.patchProcessMetadata(tool.id, capRes.process);
            onSyncedTool(capRes.process);
          }
        } else {
          toast.push({
            tone: "warning",
            title: "部分附属文件同步失败",
            description: capRes.error || "请检查磁盘文件是否存在",
          });
        }
      }

      // 2. Reload schema & tasks from disk, resetting GAB's saved task overrides to disk state
      forceResetToDiskOnLoadRef.current = !sequenceUnsupported;
      pendingOverlayRef.current = false;
      setSchemaNonce((n) => n + 1);
      setSnapshotsNonce((n) => n + 1);

      toast.push({
        tone: "success",
        title: "已从磁盘单向同步配置",
        description:
          capturedPaths.length > 0
            ? `已同步最新任务列表并重新采集 ${capturedPaths.length} 个附属文件（未改动磁盘源文件）`
            : "已同步最新磁盘任务列表到本流程预设（未改动磁盘源文件）",
      });
    } catch (err: unknown) {
      const msg = describeError(err, "从磁盘同步配置失败");
      setError(msg);
      toast.push({
        tone: "error",
        title: "从磁盘同步配置失败",
        description: msg,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncFromDisk = async () => {
    if (disabled || busy || schemaLoading) return;
    const hasCustomTaskPreset =
      !sequenceUnsupported &&
      (hasTaskDivergence || (tool.task_overrides?.length ?? 0) > 0);
    if (hasCustomTaskPreset) {
      const confirmed = await confirm({
        title: "从磁盘同步配置到 GAB 预设？",
        description:
          "将单向读取磁盘源文件并覆写本流程在 GAB 中的任务勾选与顺序，同时重新采集已勾选的附属配置文件（绝不修改磁盘源文件）。",
        confirmLabel: "同步到 GAB",
      });
      if (!confirmed) return;
    }
    await executeSyncFromDisk();
  };

  // Restore disaster-recovery snapshot
  const handleRestoreSnapshot = async (snapshot: ConfigSnapshotItem) => {
    if (busy) return;
    const confirmed = await confirm({
      title: "还原配置备份快照？",
      description: `确定将工具「${tool.tool_name || tool.name || tool.id}」的本地配置文件回滚至快照 ${snapshot.snapshot_id} 吗？此操作会覆写磁盘上的源配置文件。`,
      details: [
        `快照时间：${snapshot.created_at || "未知"}`,
        `备注：${snapshot.note || "无"}`,
        `涉及文件：${snapshot.files.length} 个`,
      ],
      confirmLabel: "确认还原",
      tone: "danger",
    });
    if (!confirmed) return;

    setBusy(true);
    setSnapshotsError(null);
    try {
      const response = await restoreProcessConfigSnapshot(
        tool.id,
        snapshot.snapshot_id
      );
      if (!response.success) {
        setSnapshotsError(response.error || "还原快照失败");
        return;
      }
      await configStore.refreshAll({ force: true });
      setSchemaNonce((n) => n + 1);
      setSnapshotsNonce((n) => n + 1);
      toast.push({
        tone: "success",
        title: "已还原磁盘配置快照",
        description: `快照 ${snapshot.snapshot_id} 已写回本地文件`,
      });
    } catch (err: unknown) {
      setSnapshotsError(describeError(err, "还原快照失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPreviewText = async () => {
    if (!previewContent) return;
    const text = formatConfigFileBody(previewContent);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        toast.push({ tone: "success", title: "已复制配置文件内容" });
        return;
      }
    } catch {
      // Fallback below
    }
    toast.push({ tone: "warning", title: "当前环境不支持一键复制" });
  };

  // Render sortable task row
  const renderTaskRow = useCallback(
    (task: ConfigSchemaTask, controls: SortableListItemControls) => {
      const index = controls.index;
      const diskInfo = diskTaskIndex.get(task.id);
      const enableChanged =
        diskInfo !== undefined &&
        Boolean(task.enabled) !== Boolean(diskInfo.task.enabled);
      const orderChanged = diskInfo !== undefined && diskInfo.index !== index;
      const missingOnDisk = diskInfo === undefined && diskTasks.length > 0;
      const displayName = task.label || task.name || task.id;
      const showSubId = Boolean(
        task.name && task.name !== displayName && task.name !== task.id
      );

      return (
        <div
          className={`flex items-center gap-2.5 rounded-opt-md px-3 py-2 transition-colors ${
            task.enabled
              ? "bg-surface-1 text-ink-primary"
              : "bg-surface-1/50 text-ink-muted"
          }`}
        >
          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            {...controls.dragHandleProps}
            disabled={controls.disabled}
            aria-label={`拖动调整「${displayName}」顺序`}
            title="拖动调整执行顺序"
            className="cursor-grab touch-none text-ink-subtle active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>

          <span className="gab-num w-5 shrink-0 text-center text-[11px] text-ink-subtle">
            {index + 1}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`truncate text-[13px] font-medium ${
                  task.enabled ? "text-ink-primary" : "text-ink-muted"
                }`}
              >
                {displayName}
              </span>
              {showSubId ? (
                <span className="truncate font-mono text-[11px] text-ink-subtle">
                  {task.name}
                </span>
              ) : null}
              {enableChanged ? (
                <GabBadge tone="running" size="sm">
                  已修改
                </GabBadge>
              ) : null}
              {orderChanged ? (
                <GabBadge tone="neutral" size="sm">
                  顺序变更
                </GabBadge>
              ) : null}
              {missingOnDisk ? (
                <GabBadge tone="warning" size="sm">
                  磁盘未发现
                </GabBadge>
              ) : null}
            </div>
            {task.meta ? (
              <p className="mt-0.5 truncate text-[11px] text-ink-subtle">
                {task.meta}
              </p>
            ) : null}
          </div>

          <OpticalToggle
            checked={Boolean(task.enabled)}
            disabled={disabled || busy || schemaLoading}
            ariaLabel={`${task.enabled ? "停用" : "启用"}任务 ${displayName}`}
            onChange={(checked) => {
              commitTasks((prev) =>
                prev.map((item) =>
                  item.id === task.id ? { ...item, enabled: checked } : item
                )
              );
            }}
          />
        </div>
      );
    },
    [busy, commitTasks, disabled, diskTaskIndex, diskTasks.length, schemaLoading]
  );

  // Build glass modal sibling tabs if present
  const previewTabItems = useMemo<readonly GabTabItem[]>(
    () =>
      (previewTarget?.siblings ?? []).map((item) => ({
        id: item.path,
        label: item.label,
      })),
    [previewTarget]
  );

  const previewMetaText = useMemo(() => {
    const parts = [
      previewContent?.path || previewActivePath,
      previewContent?.format ? previewContent.format.toUpperCase() : null,
      typeof previewContent?.size_bytes === "number"
        ? formatBytes(previewContent.size_bytes)
        : null,
    ];
    return parts.filter(Boolean).join(" · ");
  }, [previewActivePath, previewContent]);

  const showInstanceAndGroup =
    !sequenceUnsupported &&
    (instances.length > 0 || availableSequences.length > 0);
  const showAuxiliarySection =
    sequenceUnsupported || auxiliaryRows.length > 0 || showCustomInput;

  const sectionHeaderActions = (
    <div className="flex items-center gap-2">
      {overrideEnabled ? (
        <GabButton
          size="sm"
          variant="ghost"
          onClick={() => void handleSyncFromDisk()}
          disabled={disabled || busy || schemaLoading}
          title="单向读取磁盘源文件并同步到 GAB 流程预设（不改动磁盘原文件）"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${schemaLoading || busy ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          同步磁盘
        </GabButton>
      ) : null}

      {snapshots.length > 0 ? (
        <GabButton
          size="sm"
          variant="ghost"
          onClick={() => setSnapshotsOpen(true)}
          title={`存在 ${snapshots.length} 个配置备份快照（异常中断兜底还原）`}
          aria-label={`查看配置快照 (${snapshots.length})`}
        >
          <History className="h-3.5 w-3.5 text-status-warning" aria-hidden="true" />
          <span className="gab-num text-status-warning">{snapshots.length}</span>
        </GabButton>
      ) : null}

      <OpticalToggle
        checked={overrideEnabled}
        disabled={disabled || busy}
        ariaLabel="启用内部任务配置覆写"
        onChange={(checked) => void handleToggleMaster(checked)}
      />
    </div>
  );

  return (
    <>
      <SectionGroup
        indexed
        title="内部任务配置"
        divider
        actions={sectionHeaderActions}
      >
        <div className="min-w-0">
          <OpticalCollapse
            open={overrideEnabled}
            allowOverflowWhenSettled
            className="min-w-0"
          >
            <div className="space-y-6">
              {schemaData?.process_active ? (
                <div
                  role="status"
                  className="flex w-fit max-w-full items-center gap-1.5 rounded-opt-md bg-surface-1 px-2.5 py-1.5 text-xs leading-4 text-status-warning"
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>工具进程运行中：仅可只读查看与同步，运行时自动安全隔离</span>
                </div>
              ) : null}

              {schemaError ? (
                <p
                  role="alert"
                  className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
                >
                  {schemaError}
                </p>
              ) : null}

              {error ? (
                <p
                  role="alert"
                  className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-danger"
                >
                  {error}
                </p>
              ) : null}

              {!schemaLoading && !schemaError && sequenceNotFound ? (
                <p
                  role="status"
                  className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
                >
                  {sequence?.error ||
                    "未在工具磁盘配置中定位到任务序列，请确认脚本根目录与适配器绑定是否正确。"}
                </p>
              ) : null}

              {/* Sub-section: Running instance & task group */}
              {showInstanceAndGroup ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="gab-type-subhead">运行实例与任务组</h4>
                    {sequence?.index_path ? (
                      <FileSourceLink
                        path={sequence.index_path}
                        onClick={() =>
                          openFilePreview(
                            sequence.index_path ?? "",
                            "实例索引配置"
                          )
                        }
                      />
                    ) : null}
                  </div>
                  <InlinePairGrid density="default">
                    {instances.length > 0 ? (
                      <Field
                        label="运行实例"
                        layout="inline"
                        labelClassName="sm:w-20 whitespace-nowrap"
                      >
                        <OpticalSelect
                          options={instanceOptions}
                          value={selectedInstance}
                          onChange={(value) => {
                            instanceToastPendingRef.current = true;
                            setSelectedInstance(value);
                            if (error) setError(null);
                            void persistInstanceOrSequence(
                              value,
                              selectedSequence
                            );
                          }}
                          ariaLabel="选择运行实例"
                          placeholder="跟随工具默认实例"
                          disabled={disabled || busy || schemaLoading}
                          size="md"
                          className="w-full"
                          triggerClassName="w-full"
                        />
                      </Field>
                    ) : null}
                    {availableSequences.length > 0 ? (
                      <Field
                        label="任务组"
                        layout="inline"
                        labelClassName="sm:w-20 whitespace-nowrap"
                      >
                        <OpticalSelect
                          options={sequenceOptions}
                          value={selectedSequence}
                          onChange={(value) => {
                            setSelectedSequence(value);
                            if (error) setError(null);
                            void persistInstanceOrSequence(
                              selectedInstance,
                              value
                            );
                          }}
                          ariaLabel="选择任务组"
                          placeholder="跟随工具默认任务组"
                          disabled={disabled || busy || schemaLoading}
                          size="md"
                          className="w-full"
                          triggerClassName="w-full"
                        />
                      </Field>
                    ) : null}
                  </InlinePairGrid>
                </div>
              ) : null}

              {/* Sub-section: Task list with direct source file preview link */}
              {!sequenceUnsupported ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h4 className="gab-type-subhead">任务列表</h4>
                      <span className="gab-num text-xs text-ink-muted">
                        {enabledTaskCount}/{tasks.length}
                      </span>
                      {sequence?.source_path ? (
                        <FileSourceLink
                          path={sequence.source_path}
                          onClick={openSequenceSourcePreview}
                        />
                      ) : null}
                      {schemaLoading ? (
                        <span className="gab-unit">探测中…</span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <GabButton
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          commitTasks((prev) =>
                            prev.map((task) => ({ ...task, enabled: true }))
                          )
                        }
                        disabled={
                          disabled || busy || schemaLoading || tasks.length === 0
                        }
                      >
                        全选
                      </GabButton>
                      <GabButton
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          commitTasks((prev) =>
                            prev.map((task) => ({ ...task, enabled: false }))
                          )
                        }
                        disabled={
                          disabled || busy || schemaLoading || tasks.length === 0
                        }
                      >
                        全不选
                      </GabButton>
                    </div>
                  </div>

                  <SortableList<ConfigSchemaTask>
                    items={tasks}
                    getKey={(t) => t.id}
                    onReorder={(next) =>
                      commitTasks(() =>
                        next.map((task, index) => ({ ...task, order: index }))
                      )
                    }
                    renderItem={renderTaskRow}
                    ariaLabel="任务执行顺序"
                    lumaFocus={false}
                    className="flex flex-col gap-2"
                    itemClassName="rounded-opt-md"
                    allowCardDrag
                    disabled={disabled || busy || schemaLoading}
                    emptyState={
                      <div className="rounded-opt-md bg-surface-1 px-3.5 py-3 text-left">
                        <span className="gab-type-meta text-ink-muted">
                          {schemaLoading
                            ? "正在探测任务序列…"
                            : "未探测到可编辑的任务序列条目"}
                        </span>
                      </div>
                    }
                  />
                </div>
              ) : null}

              {/* Sub-section: Auxiliary config files (or primary blackbox files for non-sequence adapters) */}
              {showAuxiliarySection ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="gab-type-subhead">
                        {sequenceUnsupported ? "配置文件覆写" : "附属配置文件"}
                      </h4>
                      {modifiedAuxiliaryCount > 0 ? (
                        <GabBadge tone="warning" size="sm">
                          <AlertTriangle
                            className="mr-1 h-3 w-3"
                            aria-hidden="true"
                          />
                          {modifiedAuxiliaryCount} 项与源文件不同
                        </GabBadge>
                      ) : null}
                    </div>
                    <GabButton
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowCustomInput((v) => !v)}
                      disabled={disabled || busy}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      自定义路径
                    </GabButton>
                  </div>

                  {auxiliaryRows.length > 0 ? (
                    <div className="flex flex-col gap-2">
                      {auxiliaryRows.map((row) => {
                        const status = auxiliaryStatusMeta(
                          row.statusItem,
                          row.slot
                        );
                        return (
                          <div
                            key={row.path}
                            className="flex flex-wrap items-center justify-between gap-2.5 rounded-opt-md bg-surface-1 px-3 py-2"
                          >
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              <OpticalToggle
                                checked={row.captured}
                                disabled={
                                  disabled ||
                                  busy ||
                                  (!row.captured && !row.canCapture)
                                }
                                ariaLabel={`${row.captured ? "取消接管" : "采集并接管"}附属配置 ${row.path}`}
                                onChange={(checked) =>
                                  void handleToggleAuxiliaryFile(
                                    row.path,
                                    checked
                                  )
                                }
                              />
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                {row.hasLabel ? (
                                  <span className="truncate text-[13px] font-medium text-ink-primary">
                                    {row.label}
                                  </span>
                                ) : null}
                                <FileSourceLink
                                  path={row.path}
                                  onClick={() =>
                                    openFilePreview(row.path, row.label)
                                  }
                                />
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <GabBadge
                                tone={status.tone}
                                size="sm"
                                title={
                                  status.isModified
                                    ? "GAB 内已采集的临时配置与当前磁盘源文件不同，点击顶部「同步磁盘」可单向重新采集"
                                    : undefined
                                }
                              >
                                {status.label}
                              </GabBadge>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : sequenceUnsupported ? (
                    <p className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-ink-muted">
                      当前适配器未声明内置配置文件，可点击右上角「自定义路径」添加需要运行时临时覆写的相对路径。
                    </p>
                  ) : null}

                  {showCustomInput ? (
                    <div className="flex items-center gap-2">
                      <OpticalInput
                        type="text"
                        value={customPathInput}
                        disabled={disabled || busy}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder="相对脚本根目录路径，如 config/custom.json"
                        onChange={(event) =>
                          setCustomPathInput(event.target.value)
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void handleAddCustomPath();
                          }
                        }}
                        className="flex-1 font-mono"
                      />
                      <GabButton
                        size="md"
                        variant="secondary"
                        disabled={
                          disabled || busy || !customPathInput.trim()
                        }
                        onClick={() => void handleAddCustomPath()}
                      >
                        采集添加
                      </GabButton>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </OpticalCollapse>
        </div>
      </SectionGroup>

      {/* Glass Floating Source Document Preview Modal */}
      <ModalShell
        open={Boolean(previewTarget)}
        onClose={() => setPreviewTarget(null)}
        variant="glass"
        size="lg"
        heightMode="fixed"
        title={previewContent?.label || previewTarget?.label || "配置文件预览"}
        description={previewMetaText || previewActivePath}
        headerActions={
          <div className="flex items-center gap-1">
            <GabButton
              size="sm"
              variant="ghost"
              onClick={() => setPreviewNonce((n) => n + 1)}
              disabled={previewLoading}
              title="重新读取磁盘原文档"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${previewLoading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              刷新
            </GabButton>
            <GabButton
              size="sm"
              variant="ghost"
              onClick={() => void handleCopyPreviewText()}
              disabled={!previewContent || previewLoading}
              title="复制原文档内容"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              复制
            </GabButton>
          </div>
        }
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <span className="text-[11px] text-ink-muted">
              只读预览磁盘源文件 · GAB 仅在运行时临时覆写，任务结束自动还原
            </span>
            <GabButton
              size="sm"
              variant="secondary"
              onClick={() => setPreviewTarget(null)}
            >
              关闭
            </GabButton>
          </div>
        }
      >
        <div className="flex h-full min-h-0 flex-col gap-3">
          {previewTabItems.length > 1 ? (
            <GabTabs
              items={previewTabItems}
              value={previewActivePath}
              onChange={(nextPath) => {
                setPreviewActivePath(nextPath);
                setPreviewError(null);
              }}
              variant="segmented"
              size="sm"
              ariaLabel="关联配置文件切换"
            />
          ) : null}

          {previewLoading ? (
            <div className="flex flex-1 items-center justify-center gap-2 py-12 text-xs text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在读取磁盘源文件…</span>
            </div>
          ) : previewError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-danger"
            >
              {previewError}
            </p>
          ) : (
            <pre className="min-h-0 flex-1 overflow-auto rounded-opt-md bg-surface-1/70 p-3.5 font-mono text-xs leading-5 text-ink-primary whitespace-pre-wrap break-all">
              {previewContent ? formatConfigFileBody(previewContent) : ""}
            </pre>
          )}
        </div>
      </ModalShell>

      {/* Disaster-Recovery Snapshots Glass Modal */}
      <ModalShell
        open={snapshotsOpen}
        onClose={() => setSnapshotsOpen(false)}
        variant="glass"
        size="md"
        title="配置备份快照"
        description="任务异常中断或强杀导致未自动还原时，可在此一键回滚运行前的磁盘原文件"
        headerActions={
          <GabButton
            size="sm"
            variant="ghost"
            onClick={() => setSnapshotsNonce((n) => n + 1)}
            disabled={snapshotsLoading}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${snapshotsLoading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            刷新
          </GabButton>
        }
      >
        <div className="space-y-2.5">
          {snapshotsError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-danger"
            >
              {snapshotsError}
            </p>
          ) : null}

          {snapshotsLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在加载快照列表…</span>
            </div>
          ) : snapshots.length === 0 ? (
            <p className="rounded-opt-md bg-surface-1 px-3 py-4 text-center text-xs text-ink-muted">
              暂无残留备份快照，所有运行前临时覆写均已正常还原。
            </p>
          ) : (
            snapshots.map((snap) => (
              <div
                key={snap.snapshot_id}
                className="flex items-center justify-between gap-3 rounded-opt-md bg-surface-1 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <GabBadge tone="warning" size="sm">
                      {snapshotKindLabel(snap.kind)}
                    </GabBadge>
                    <span className="truncate font-mono text-[11px] text-ink-secondary">
                      {snap.snapshot_id}
                    </span>
                  </div>
                  <p className="truncate text-xs text-ink-muted">
                    {snap.note || "运行前备份"} · {snap.files.length} 个文件
                    {snap.created_at ? ` · ${snap.created_at}` : ""}
                  </p>
                </div>
                <GabButton
                  size="sm"
                  variant="secondary"
                  disabled={busy || Boolean(schemaData?.process_active)}
                  onClick={() => void handleRestoreSnapshot(snap)}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  还原
                </GabButton>
              </div>
            ))
          )}
        </div>
      </ModalShell>
    </>
  );
}
