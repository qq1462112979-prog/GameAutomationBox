import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Boxes,
  CheckCircle2,
  FileCode2,
  FlaskConical,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  createAdapterDraft,
  deleteAdapter,
  getAdapterDetail,
  getAdapters,
  pickDialogPath,
  saveAdapterYaml,
  testAdapter,
} from "../../api/client.js";
import type {
  AdapterDetailPayload,
  AdapterDraftResponse,
  AdapterSummaryItem,
  AdapterTestResponse,
} from "../../api/types.js";
import {
  OpticalScrollArea,
  OpticalSegmentedControl,
  type OpticalSegmentedOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";

type AdapterFilter = "all" | "builtin" | "custom";
type PaneMode = "detail" | "builder";
type PickTarget = "draft" | "test";
type DraftProbeSummary = NonNullable<AdapterDraftResponse["probe_summary"]>;

const ADAPTER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const FILTER_OPTIONS: readonly OpticalSegmentedOption<AdapterFilter>[] = [
  { value: "all", label: "全部" },
  { value: "builtin", label: "内置" },
  { value: "custom", label: "用户覆盖" },
];

const INPUT_CLASS =
  "h-8 w-full rounded-lg bg-surface-3 px-2.5 text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
const INPUT_MONO_CLASS = `${INPUT_CLASS} font-mono`;
const PRIMARY_BTN_CLASS =
  "optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const TONAL_BTN_CLASS =
  "optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const GHOST_BTN_CLASS =
  "optical-btn-ghost inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const DANGER_BTN_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-status-danger px-3.5 text-xs font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function formatModeLabel(mode: string | undefined): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (normalized === "cli") return "CLI";
  if (normalized === "config_driven") return "配置驱动";
  if (normalized === "gui_observe") return "GUI 观测";
  if (normalized === "auto") return "自动识别";
  return mode?.trim() || "—";
}

function formatTakeoverMode(mode: string | undefined): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (!normalized) return "—";
  if (normalized === "none") return "无接管";
  if (normalized === "window") return "窗口接管";
  if (normalized === "web") return "Web 接管";
  if (normalized === "web_ui") return "Web UI 接管";
  if (normalized === "webui") return "WebUI 接管";
  if (normalized === "native_window") return "原生窗口接管";
  if (normalized === "auto") return "自动识别";
  return mode?.trim() || "—";
}

function formatStuckPolicy(policy: string): string {
  if (policy === "terminate_and_next") return "终止并继续下一项";
  if (policy === "ignore") return "忽略不强杀";
  if (policy === "abort_queue") return "终止并中止队列";
  return policy || "terminate_and_next";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asText(item))
    .filter((item) => item.length > 0);
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function ContractRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
      <span className="shrink-0 text-[10px] text-ink-muted">{label}：</span>
      <span className="min-w-0 flex-1 text-[11px] leading-5 text-ink-secondary">
        {children}
      </span>
    </div>
  );
}

function ContractChipList({
  items,
  empty = "无",
}: {
  items: readonly string[];
  empty?: string;
}) {
  if (items.length === 0) {
    return <span className="text-[11px] text-ink-muted">{empty}</span>;
  }
  return (
    <span className="inline-flex flex-wrap gap-1">
      {items.map((item, index) => (
        <code
          key={`${index}-${item}`}
          className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary"
        >
          {item}
        </code>
      ))}
    </span>
  );
}

function ContractCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-3 p-3">
      <p className="text-[11px] font-medium text-ink-primary">{title}</p>
      <div className="mt-2 space-y-1.5">{children}</div>
    </div>
  );
}

/**
 * Phase 2C Adapter Center: built-in & user-override spec viewer, raw YAML editor,
 * local-directory draft builder, and directory match tester.
 */
export function AdapterCenterTab() {
  const toast = useGabToast();
  const { refreshState } = useGabStore();
  const baseId = useId();
  const detailSeqRef = useRef(0);

  const [adapters, setAdapters] = useState<AdapterSummaryItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<AdapterFilter>("all");
  const [query, setQuery] = useState("");

  const [mode, setMode] = useState<PaneMode>("detail");
  const [activeId, setActiveId] = useState("");
  const [detail, setDetail] = useState<AdapterDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [rawYaml, setRawYaml] = useState("");
  const [originalYaml, setOriginalYaml] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [probeSummary, setProbeSummary] = useState<DraftProbeSummary | null>(null);

  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const [draftAdapterId, setDraftAdapterId] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftRootDir, setDraftRootDir] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);

  const [pickingDir, setPickingDir] = useState<PickTarget | null>(null);
  const [testRootDir, setTestRootDir] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AdapterTestResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const loadDetail = useCallback(async (adapterId: string) => {
    const seq = ++detailSeqRef.current;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await getAdapterDetail(adapterId);
      if (seq !== detailSeqRef.current) return;
      if (res.success === false || !res.adapter) {
        setDetail(null);
        setRawYaml("");
        setOriginalYaml("");
        setDetailError(res.error || "未找到该适配器");
        return;
      }
      const nextDetail = res.adapter;
      const nextYaml = typeof nextDetail._raw_yaml === "string" ? nextDetail._raw_yaml : "";
      setDetail(nextDetail);
      setRawYaml(nextYaml);
      setOriginalYaml(nextYaml);
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      setDetail(null);
      setRawYaml("");
      setOriginalYaml("");
      setDetailError(describeError(err, "加载适配器详情失败"));
    } finally {
      if (seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }, []);

  const refreshList = useCallback(async (): Promise<AdapterSummaryItem[]> => {
    const res = await getAdapters();
    const items = Array.isArray(res.adapters) ? res.adapters : [];
    setAdapters(items);
    return items;
  }, []);

  // Initial list fetch + auto-select the first registered adapter.
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      setListLoading(true);
      setListError(null);
      try {
        const res = await getAdapters();
        if (cancelled) return;
        const items = Array.isArray(res.adapters) ? res.adapters : [];
        setAdapters(items);
        const first = items[0];
        if (first) {
          setActiveId(first.adapter_id);
          void loadDetail(first.adapter_id);
        }
      } catch (err) {
        if (!cancelled) {
          setListError(describeError(err, "加载适配器列表失败"));
        }
      } finally {
        if (!cancelled) setListLoading(false);
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
      detailSeqRef.current += 1;
    };
  }, [loadDetail]);

  const filteredAdapters = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return adapters.filter((item) => {
      if (filter === "builtin" && !item.is_builtin) return false;
      if (filter === "custom" && item.is_builtin) return false;
      if (!needle) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.adapter_id.toLowerCase().includes(needle) ||
        (item.description ?? "").toLowerCase().includes(needle)
      );
    });
  }, [adapters, filter, query]);

  const isDirty = rawYaml !== originalYaml;
  const isProtected =
    activeId === "generic" ||
    detail?.is_builtin === true ||
    detail?._file_path === "(builtin)";
  const canSave =
    mode === "detail" &&
    Boolean(activeId) &&
    !isProtected &&
    !saving &&
    rawYaml.trim().length > 0 &&
    (isDirty || isDraft);
  const canDelete =
    mode === "detail" && Boolean(activeId) && !isProtected && !isDraft;

  const handleSelect = useCallback(
    (adapterId: string) => {
      setMode("detail");
      setActiveId(adapterId);
      setDetail(null);
      setRawYaml("");
      setOriginalYaml("");
      setIsDraft(false);
      setProbeSummary(null);
      setTestResult(null);
      setTestError(null);
      setDetailError(null);
      void loadDetail(adapterId);
    },
    [loadDetail]
  );

  const openBuilder = useCallback(() => {
    setMode("builder");
    setProbeSummary(null);
    setTestResult(null);
    setTestError(null);
  }, []);

  const handleSave = useCallback(async () => {
    if (!activeId || saving) return;
    setSaving(true);
    try {
      const res = await saveAdapterYaml(activeId, rawYaml);
      if (res.success === false) {
        toast({
          type: "error",
          title: "保存适配器失败",
          description: res.error || res.message || activeId,
        });
        return;
      }
      toast({
        type: "success",
        title: res.message || "适配器 YAML 已保存",
        description: `adapter_id: ${activeId}`,
      });
      setIsDraft(false);
      setProbeSummary(null);
      await refreshList();
      try {
        const detailRes = await getAdapterDetail(activeId);
        if (detailRes.success !== false && detailRes.adapter) {
          const nextDetail = detailRes.adapter;
          const nextYaml =
            typeof nextDetail._raw_yaml === "string" ? nextDetail._raw_yaml : rawYaml;
          setDetail(nextDetail);
          setRawYaml(nextYaml);
          setOriginalYaml(nextYaml);
        }
      } catch {
        // Saved successfully; keep the current editor content if detail refresh fails.
      }
      if (typeof refreshState === "function") {
        await refreshState();
      }
    } catch (err) {
      toast({
        type: "error",
        title: "保存适配器失败",
        description: describeError(err, activeId),
      });
    } finally {
      setSaving(false);
    }
  }, [activeId, rawYaml, refreshList, refreshState, saving, toast]);

  const handleConfirmDelete = useCallback(async () => {
    if (!activeId || deleting || !canDelete) return;
    setDeleting(true);
    try {
      const res = await deleteAdapter(activeId);
      if (res.success === false) {
        toast({
          type: "error",
          title: "删除适配器失败",
          description: res.error || res.message || activeId,
        });
        setDeleteOpen(false);
        return;
      }
      toast({
        type: "success",
        title: res.message || "已删除自定义适配器覆盖",
        description: `adapter_id: ${activeId}`,
      });
      setDeleteOpen(false);
      const deletedId = activeId;
      const items = await refreshList();
      if (typeof refreshState === "function") {
        await refreshState();
      }
      const fallback =
        items.find((item) => item.adapter_id !== deletedId) ?? items[0];
      setIsDraft(false);
      setProbeSummary(null);
      setTestResult(null);
      setTestError(null);
      if (fallback) {
        setActiveId(fallback.adapter_id);
        setDetail(null);
        setRawYaml("");
        setOriginalYaml("");
        void loadDetail(fallback.adapter_id);
      } else {
        setActiveId("");
        setDetail(null);
        setRawYaml("");
        setOriginalYaml("");
      }
    } catch (err) {
      toast({
        type: "error",
        title: "删除适配器失败",
        description: describeError(err, activeId),
      });
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  }, [activeId, canDelete, deleting, loadDetail, refreshList, refreshState, toast]);

  const handleDiscardDraft = useCallback(async () => {
    setIsDraft(false);
    setProbeSummary(null);
    setTestResult(null);
    setTestError(null);
    setDiscardOpen(false);
    setDraftAdapterId("");
    setDraftName("");
    setDraftDescription("");
    setDraftRootDir("");
    const fallback = adapters[0] ?? null;
    if (fallback) {
      setMode("detail");
      setActiveId(fallback.adapter_id);
      setDetail(null);
      setRawYaml("");
      setOriginalYaml("");
      await loadDetail(fallback.adapter_id);
    } else {
      setActiveId("");
      setDetail(null);
      setRawYaml("");
      setOriginalYaml("");
    }
    toast({
      type: "info",
      title: "已丢弃未保存的适配器草稿",
    });
  }, [adapters, loadDetail, toast]);

  const handleRequestDiscardDraft = useCallback(() => {
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    void handleDiscardDraft();
  }, [handleDiscardDraft, isDirty]);

  const handlePickDir = useCallback(
    async (target: PickTarget) => {
      if (pickingDir) return;
      setPickingDir(target);
      const current = target === "draft" ? draftRootDir : testRootDir;
      try {
        const res = await pickDialogPath({
          mode: "folder",
          initial_dir: current.trim() || undefined,
          title: target === "draft" ? "选择脚本工具目录" : "选择用于匹配测试的本地目录",
        });
        if (res.success && res.path) {
          if (target === "draft") {
            setDraftRootDir(res.path);
          } else {
            setTestRootDir(res.path);
          }
        } else if (res.error) {
          toast({
            type: "error",
            title: "选择目录失败",
            description: res.error,
          });
        }
      } catch (err) {
        toast({
          type: "error",
          title: "选择目录失败",
          description: describeError(err, "无法打开目录选择对话框"),
        });
      } finally {
        setPickingDir(null);
      }
    },
    [draftRootDir, pickingDir, testRootDir, toast]
  );

  const handleGenerateDraft = useCallback(async () => {
    if (draftBusy) return;
    const cleanId = draftAdapterId.trim();
    if (!cleanId) {
      toast({
        type: "error",
        title: "请填写 adapter_id",
        description: "例如 my_script，仅允许字母、数字、下划线与连字符。",
      });
      return;
    }
    if (!ADAPTER_ID_PATTERN.test(cleanId)) {
      toast({
        type: "error",
        title: "adapter_id 格式非法",
        description: "仅允许字母、数字、下划线与连字符，且须以字母或数字开头（最多 64 位）。",
      });
      return;
    }
    setDraftBusy(true);
    try {
      const res = await createAdapterDraft({
        adapter_id: cleanId,
        name: draftName.trim() || undefined,
        description: draftDescription.trim() || undefined,
        root_dir: draftRootDir.trim() || undefined,
      });
      if (res.success === false) {
        toast({
          type: "error",
          title: "生成 YAML 草稿失败",
          description: res.error || cleanId,
        });
        return;
      }
      const nextId = res.adapter_id || res.adapter?.adapter_id || cleanId;
      let nextYaml = "";
      if (typeof res.raw_yaml === "string") {
        nextYaml = res.raw_yaml;
      } else if (res.adapter && typeof res.adapter._raw_yaml === "string") {
        nextYaml = res.adapter._raw_yaml;
      }
      setActiveId(nextId);
      setDetail(res.adapter ?? null);
      setRawYaml(nextYaml);
      setOriginalYaml(nextYaml);
      setIsDraft(true);
      setProbeSummary(res.probe_summary ?? null);
      setDetailError(null);
      setTestResult(null);
      setTestError(null);
      if (draftRootDir.trim() && !testRootDir.trim()) {
        setTestRootDir(draftRootDir.trim());
      }
      setMode("detail");
      toast({
        type: "success",
        title: "已生成 YAML 草稿",
        description: `adapter_id: ${nextId} · 请检查后保存`,
      });
      try {
        await refreshList();
      } catch {
        // Draft is not persisted yet; list refresh is best-effort.
      }
    } catch (err) {
      toast({
        type: "error",
        title: "生成 YAML 草稿失败",
        description: describeError(err, cleanId),
      });
    } finally {
      setDraftBusy(false);
    }
  }, [
    draftAdapterId,
    draftBusy,
    draftDescription,
    draftName,
    draftRootDir,
    refreshList,
    testRootDir,
    toast,
  ]);

  const handleTest = useCallback(async () => {
    if (!activeId || testing) return;
    const targetDir = testRootDir.trim();
    if (!targetDir) {
      setTestError("请先填写或选择用于测试的本地目录");
      return;
    }
    setTesting(true);
    setTestError(null);
    try {
      const res = await testAdapter(activeId, {
        root_dir: targetDir,
        raw_yaml: rawYaml,
      });
      setTestResult(res);
      if (res.success === false && res.error) {
        setTestError(res.error);
      }
    } catch (err) {
      setTestResult(null);
      setTestError(describeError(err, "目录匹配测试失败"));
    } finally {
      setTesting(false);
    }
  }, [activeId, rawYaml, testRootDir, testing]);

  const displayName =
    detail?.name?.trim() || draftName.trim() || activeId || "未命名适配器";
  const displayVersion = detail?.version?.trim();
  const displayExecutionMode =
    detail?.execution_mode || (isDraft ? probeSummary?.execution_mode : undefined);
  const displayTakeoverMode = detail?.takeover_mode;
  const isBuiltin = detail ? detail.is_builtin === true : false;

  const contract = useMemo(() => {
    const det = asRecord(detail?.detection);
    const cli = asRecord(detail?.cli_parameters);
    const ws = asRecord(detail?.web_service);
    const obs = asRecord(detail?.observation);
    const wd = asRecord(obs.default_watchdog);
    const cfg = asRecord(detail?.config_schema);
    const ver = asRecord(detail?.versioning);
    const rt = asRecord(detail?.runtime);

    const flags = Array.isArray(cli.flags) ? cli.flags.map(asRecord) : [];
    const presets = Array.isArray(cli.presets)
      ? cli.presets.map(asRecord)
      : [];
    const configFiles = Array.isArray(cfg.config_files)
      ? cfg.config_files.map(asRecord)
      : [];
    const taskSequences = Array.isArray(cfg.task_sequences)
      ? cfg.task_sequences.map(asRecord)
      : [];
    const envEntries = Object.entries(asRecord(rt.env)).map(
      ([key, value]) => `${key}=${asText(value)}`
    );
    const successExitCodes = Array.isArray(obs.success_exit_codes)
      ? obs.success_exit_codes.map(asText).filter(Boolean)
      : [];
    const helpFlags = asStringList(cli.help_flags);
    const runtimeTakeover = asText(rt.takeover_mode);
    const runtimeExecution = asText(rt.execution_mode);

    return {
      detection: {
        signatureFiles: asStringList(det.signature_files),
        cliCandidates: asStringList(det.cli_candidates),
        guiCandidates: asStringList(det.gui_candidates),
        scriptExtensions: asStringList(det.script_extensions),
        requireAdminHint: det.require_admin_hint === true,
      },
      cli: {
        defaultArgs: asText(cli.default_args),
        guiDefaultArgs: asText(cli.gui_default_args),
        supportsHelpProbe: cli.supports_help_probe !== false,
        helpFlags: helpFlags.length > 0 ? helpFlags : ["--help", "-h"],
        presets: presets.map((preset) => ({
          name: asText(preset.name),
          args: asText(preset.args),
          desc: asText(preset.desc),
        })),
        flags: flags.map((flag) => ({
          flag: asText(flag.flag),
          alias: asText(flag.alias),
          label: asText(flag.label),
          description: asText(flag.description),
          takesValue: flag.takes_value === true,
          valueHint: asText(flag.value_hint),
          recommended: flag.recommended === true,
          defaultValue: flag.default,
        })),
      },
      config: {
        supportsSchemaEdit: cfg.supports_schema_edit === true,
        files: configFiles.map((file) => ({
          format: asText(file.format) || "json",
          label: asText(file.label) || asText(file.key),
          path: asText(file.path),
        })),
        taskSequences: taskSequences.map((seq) => ({
          label: asText(seq.label) || asText(seq.key),
          instanceMode: asText(seq.instance_mode) || "single",
          storageMode: asText(seq.storage_mode) || "object_list",
          pathTemplate: asText(seq.path_template),
        })),
      },
      observation: {
        externalLogPath: asText(obs.default_external_log_path),
        candidateLogPaths: asStringList(obs.candidate_log_paths),
        logEncoding: asText(obs.log_encoding) || "auto",
        completeKeywords: asStringList(obs.complete_keywords),
        blockedKeywords: asStringList(obs.blocked_keywords),
        noiseKeywords: asStringList(obs.noise_keywords),
        successExitCodes:
          successExitCodes.length > 0 ? successExitCodes : ["0"],
        watchdog: {
          maxDurationMinutes: asNumber(wd.max_duration_minutes, 45),
          logIdleMinutes: asNumber(wd.log_idle_minutes, 10),
          minRuntimeSeconds: asNumber(wd.min_runtime_seconds, 5),
          maxRetries: asNumber(wd.max_retries, 1),
          onStuckPolicy: formatStuckPolicy(asText(wd.on_stuck_policy)),
        },
      },
      process: {
        executionMode: runtimeExecution || displayExecutionMode || "cli",
        associatedProcesses: asStringList(rt.associated_processes),
        processHints: asStringList(rt.process_hints),
        envEntries,
        requiresGameEnv: rt.requires_game_env !== false,
        windowTitleHints: asStringList(rt.window_title_hints),
      },
      takeover: {
        takeoverMode: runtimeTakeover || displayTakeoverMode || "auto",
        webEnabled: ws.enabled === true,
        launchMode: asText(ws.launch_mode) || "gui",
        singleInstance: ws.single_instance !== false,
        autoSyncUrl: ws.auto_sync_url !== false,
        defaultPort: asNumber(ws.default_port, 0),
        defaultWebUrlTemplate: asText(ws.default_web_url_template),
        portConfigPath: asText(ws.port_config_path),
        portConfigField: asText(ws.port_config_field),
        enabledConfigField: asText(ws.enabled_config_field),
        reclaimPorts: asStringList(ws.reclaim_ports),
        detectPorts: asStringList(ws.detect_ports),
      },
      versioning: {
        probeOrder: asStringList(ver.probe_order),
        versionFiles: asStringList(ver.version_files),
        versionField: asText(ver.version_field),
        cliVersionFlag: asText(ver.cli_version_flag),
        updateMethod: asText(ver.update_method) || "github_release",
        githubRepo: asText(ver.github_repo),
        branch: asText(ver.branch) || "main",
      },
    };
  }, [detail, displayExecutionMode, displayTakeoverMode]);

  const matchedSignatures = testResult
    ? toStringList(testResult.matched_signatures)
    : [];
  const totalSignatures = testResult
    ? toStringList(testResult.total_signatures)
    : [];
  const foundCliExecutables = testResult
    ? toStringList(testResult.found_cli_executables)
    : [];
  const foundGuiExecutables = testResult
    ? toStringList(testResult.found_gui_executables)
    : [];
  const diagnostics = testResult ? toStringList(testResult.diagnostics) : [];

  const yamlEditorId = `${baseId}-yaml`;
  const draftIdInputId = `${baseId}-draft-id`;
  const draftNameInputId = `${baseId}-draft-name`;
  const draftDescInputId = `${baseId}-draft-desc`;
  const draftRootInputId = `${baseId}-draft-root`;
  const testRootInputId = `${baseId}-test-root`;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
        {/* Left Pane: adapter list */}
        <aside className="flex min-w-0 flex-col gap-3 rounded-2xl bg-surface-1 p-3.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索适配器名称或 ID"
              aria-label="搜索适配器"
              className={`${INPUT_CLASS} pl-8`}
            />
          </div>

          <OpticalSegmentedControl<AdapterFilter>
            options={FILTER_OPTIONS}
            value={filter}
            onChange={setFilter}
            ariaLabel="适配器来源筛选"
            className="w-full"
          />

          <button
            type="button"
            onClick={openBuilder}
            className={`${TONAL_BTN_CLASS} w-full`}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            + 生成新草稿
          </button>

          <div className="flex items-center justify-between px-1 text-[10px] text-ink-subtle">
            <span className="font-mono uppercase tracking-wider">Adapters</span>
            <span className="optical-tabular font-mono">
              {filteredAdapters.length} / {adapters.length}
            </span>
          </div>

          {listError ? (
            <p className="rounded-xl bg-surface-2 px-3 py-2 text-[11px] leading-5 text-status-danger">
              {listError}
            </p>
          ) : null}

          {listLoading ? (
            <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-3 text-xs text-ink-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              正在加载适配器…
            </div>
          ) : filteredAdapters.length === 0 ? (
            <p className="rounded-xl bg-surface-2 px-3 py-4 text-[11px] leading-5 text-ink-muted">
              {adapters.length === 0
                ? "尚未发现任何适配器。"
                : "没有符合当前筛选条件的适配器。"}
            </p>
          ) : (
            <OpticalScrollArea
              className="max-h-[520px]"
              viewportClassName="max-h-[520px] pr-1"
              meltSurface="surface-1"
            >
              <div
                className="optical-luma-list space-y-1.5"
                role="listbox"
                aria-label="适配器列表"
              >
                {filteredAdapters.map((item) => {
                  const selected =
                    mode === "detail" && item.adapter_id === activeId;
                  return (
                    <button
                      key={item.adapter_id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-selected={selected ? "true" : "false"}
                      onClick={() => handleSelect(item.adapter_id)}
                      className="optical-luma-item flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150"
                    >
                      <Boxes
                        className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-ink-primary">
                          {item.name || item.adapter_id}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-subtle">
                          {item.adapter_id}
                        </span>
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] text-ink-muted">
                        {item.is_builtin ? "内置" : "自定义"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </OpticalScrollArea>
          )}
        </aside>

        {/* Right Pane: builder or detail/editor */}
        <section className="min-w-0 rounded-2xl bg-surface-1 p-5">
          {mode === "builder" ? (
            <div className="space-y-4">
              <div>
                <p className="gab-eyebrow">Adapter Draft Builder</p>
                <h2 className="mt-1 text-sm font-medium text-ink-primary">
                  生成新适配器草稿
                </h2>
                <p className="mt-1 text-[11px] leading-5 text-ink-secondary">
                  填写基础信息与可选本地目录，后端会探测可执行入口、CLI 参数与版本信息，
                  生成待确认的 YAML 草稿（不会直接写入磁盘）。
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label htmlFor={draftIdInputId} className="block">
                  <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                    adapter_id <span className="text-status-danger">*</span>
                  </span>
                  <input
                    id={draftIdInputId}
                    type="text"
                    value={draftAdapterId}
                    onChange={(event) => setDraftAdapterId(event.target.value)}
                    placeholder="my_script"
                    spellCheck={false}
                    autoComplete="off"
                    className={INPUT_MONO_CLASS}
                  />
                  <span className="mt-1 block text-[10px] text-ink-subtle">
                    仅允许字母、数字、下划线与连字符，例如 my_script
                  </span>
                </label>

                <label htmlFor={draftNameInputId} className="block">
                  <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                    显示名称
                  </span>
                  <input
                    id={draftNameInputId}
                    type="text"
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    placeholder="例如：我的自动化脚本"
                    className={INPUT_CLASS}
                  />
                </label>
              </div>

              <label htmlFor={draftDescInputId} className="block">
                <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                  描述
                </span>
                <textarea
                  id={draftDescInputId}
                  value={draftDescription}
                  onChange={(event) => setDraftDescription(event.target.value)}
                  rows={2}
                  placeholder="简要说明该适配器面向的脚本工具与识别特征"
                  className="w-full resize-y rounded-lg bg-surface-3 px-2.5 py-2 text-xs leading-relaxed text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover"
                />
              </label>

              <div>
                <label
                  htmlFor={draftRootInputId}
                  className="mb-1 block text-[11px] font-medium text-ink-secondary"
                >
                  本地工具目录（可选）
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id={draftRootInputId}
                    type="text"
                    value={draftRootDir}
                    onChange={(event) => setDraftRootDir(event.target.value)}
                    placeholder="例如 F:\\Tools\\my_script"
                    spellCheck={false}
                    autoComplete="off"
                    className={INPUT_MONO_CLASS}
                  />
                  <button
                    type="button"
                    disabled={pickingDir === "draft"}
                    onClick={() => {
                      void handlePickDir("draft");
                    }}
                    className={TONAL_BTN_CLASS}
                  >
                    {pickingDir === "draft" ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    浏览目录
                  </button>
                </div>
                <span className="mt-1 block text-[10px] leading-4 text-ink-subtle">
                  留空则生成纯骨架草稿；指定目录后会自动探测入口与参数并预填。
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={draftBusy}
                  onClick={() => {
                    void handleGenerateDraft();
                  }}
                  className={PRIMARY_BTN_CLASS}
                >
                  {draftBusy ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {draftBusy ? "正在扫描生成…" : "扫描目录并生成 YAML 草稿"}
                </button>
              </div>
            </div>
          ) : detailLoading && !detail && !isDraft ? (
            <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-4 py-6 text-xs text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              正在加载适配器详情…
            </div>
          ) : detailError && !detail && !isDraft ? (
            <div className="rounded-xl bg-surface-2 px-4 py-5">
              <p className="text-xs font-medium text-status-danger">
                加载适配器详情失败
              </p>
              <p className="mt-1 text-[11px] leading-5 text-ink-secondary">
                {detailError}
              </p>
            </div>
          ) : !activeId && !isDraft ? (
            <div className="rounded-xl bg-surface-2 px-4 py-6 text-xs leading-5 text-ink-muted">
              请从左侧选择一个适配器查看 YAML 规范，或点击「+ 生成新草稿」创建自定义适配器。
            </div>
          ) : (
            <div className="space-y-4">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-sm font-medium text-ink-primary">
                      {displayName}
                    </h2>
                    <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted">
                      {isBuiltin ? "内置" : "自定义"}
                    </span>
                    {isDraft ? (
                      <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-status-warning">
                        草稿未保存
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-ink-subtle">
                    <span>{activeId}</span>
                    {displayVersion ? (
                      <span className="optical-tabular">
                        v{displayVersion.replace(/^v/i, "")}
                      </span>
                    ) : null}
                    {detail &&
                    typeof detail._file_path === "string" &&
                    detail._file_path ? (
                      <span className="truncate">{detail._file_path}</span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[10px] text-ink-secondary">
                    执行模式 · {formatModeLabel(displayExecutionMode)}
                  </span>
                  <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[10px] text-ink-secondary">
                    接管模式 · {formatTakeoverMode(displayTakeoverMode)}
                  </span>
                </div>
              </div>

              {isProtected ? (
                <div className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-[11px] leading-5 text-ink-secondary">
                  <span className="font-mono text-ink-primary">generic</span>{" "}
                  是内置受保护基准适配器，只读且不可删除。如需定制，请点击左侧「+ 生成新草稿」创建自定义适配器。
                </div>
              ) : null}

              {/* Draft probe summary */}
              {isDraft && probeSummary ? (
                <div className="rounded-xl bg-surface-2 p-3.5">
                  <p className="gab-eyebrow">目录探测摘要</p>
                  <div className="mt-2.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-subtle">执行模式</p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                        {formatModeLabel(probeSummary.execution_mode)}
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-subtle">CLI 参数数量</p>
                      <p className="optical-tabular mt-0.5 font-mono text-[11px] text-ink-primary">
                        {typeof probeSummary.flags_count === "number"
                          ? probeSummary.flags_count
                          : 0}
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-subtle">GitHub 仓库</p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                        {probeSummary.github_repo?.trim() || "—"}
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-subtle">版本</p>
                      <p className="optical-tabular mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                        {probeSummary.current_version?.trim() || "—"}
                      </p>
                    </div>
                  </div>
                  {probeSummary.root_dir ? (
                    <p className="mt-2 truncate font-mono text-[10px] text-ink-subtle">
                      扫描目录: {probeSummary.root_dir}
                    </p>
                  ) : null}
                  {Array.isArray(probeSummary.manual_todo) &&
                  probeSummary.manual_todo.length > 0 ? (
                    <div className="mt-3">
                      <p className="text-[10px] font-medium text-ink-secondary">
                        待人工确认清单
                      </p>
                      <ul className="mt-1.5 space-y-1">
                        {probeSummary.manual_todo.map((todo, index) => (
                          <li
                            key={`${index}-${todo}`}
                            className="flex items-start gap-2 text-[11px] leading-5 text-ink-secondary"
                          >
                            <span
                              className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-[3px] bg-surface-3"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 break-words">{todo}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 7-dimension adapter contract preview (renderAdapterContractHtml parity) */}
              {detail ? (
                <div className="rounded-xl bg-surface-2 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="gab-eyebrow">ADAPTER CONTRACT · 7 DIMENSIONS</p>
                    <p className="text-[11px] font-medium text-ink-secondary">
                      7 维适配器契约预览
                    </p>
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                    <ContractCard title="[1] 基本信息">
                      <ContractRow label="adapter_id">
                        <code className="font-mono text-[10px] text-ink-primary">
                          {asText(detail.adapter_id) || activeId || "—"}
                        </code>
                      </ContractRow>
                      <ContractRow label="名称 / 版本">
                        {asText(detail.name) || "—"} · v
                        {asText(detail.version).replace(/^v/i, "") || "1.0.0"}
                      </ContractRow>
                      <ContractRow label="作者">
                        {asText(detail.author) || "GAB"}
                      </ContractRow>
                      <ContractRow label="来源">
                        {isBuiltin ? "内置基准适配器" : "用户 YAML 扩展"}
                        {asText(detail._file_path)
                          ? ` · ${asText(detail._file_path)}`
                          : ""}
                      </ContractRow>
                      <ContractRow label="描述">
                        {asText(detail.description) ||
                          "通用标准脚本适配器：按统一契约调度进程、探测参数与采集日志。"}
                      </ContractRow>
                    </ContractCard>

                    <ContractCard title="[2] 执行模式与入口">
                      <ContractRow label="执行模式">
                        {formatModeLabel(contract.process.executionMode)}
                      </ContractRow>
                      <ContractRow label="特征文件">
                        <ContractChipList
                          items={contract.detection.signatureFiles}
                          empty="通用全目录扫描"
                        />
                      </ContractRow>
                      <ContractRow label="CLI 入口候选">
                        <ContractChipList
                          items={contract.detection.cliCandidates}
                          empty="自动扫描"
                        />
                      </ContractRow>
                      <ContractRow label="GUI 入口候选">
                        <ContractChipList items={contract.detection.guiCandidates} />
                      </ContractRow>
                      <ContractRow label="支持后缀 / 权限">
                        <ContractChipList
                          items={contract.detection.scriptExtensions}
                          empty=".exe/.py/.bat/.cmd"
                        />
                        <span className="ml-1 text-[10px] text-ink-muted">
                          {contract.detection.requireAdminHint
                            ? "建议管理员权限"
                            : "普通权限即可"}
                        </span>
                      </ContractRow>
                      <ContractRow label="默认 CLI / GUI 参数">
                        <ContractChipList
                          items={[
                            contract.cli.defaultArgs || "(无)",
                            `GUI: ${contract.cli.guiDefaultArgs || "(无)"}`,
                          ]}
                        />
                      </ContractRow>
                      <ContractRow label="帮助探测">
                        {contract.cli.supportsHelpProbe
                          ? `启用 ${contract.cli.helpFlags.join("/")} 探测`
                          : "禁用后台 --help 探测"}
                        {contract.cli.flags.length > 0
                          ? ` · 声明 ${contract.cli.flags.length} 个参数`
                          : ""}
                        {contract.cli.presets.length > 0
                          ? ` · ${contract.cli.presets.length} 组预设`
                          : ""}
                      </ContractRow>
                    </ContractCard>

                    <ContractCard title="[3] 配置模式">
                      <ContractRow label="结构化编辑">
                        {contract.config.supportsSchemaEdit
                          ? "已启用"
                          : "只读槽位声明"}
                      </ContractRow>
                      <ContractRow label="配置文件槽位">
                        {contract.config.files.length > 0 ? (
                          <span className="flex flex-col gap-1">
                            {contract.config.files.map((file, index) => (
                              <span
                                key={`${index}-${file.path}`}
                                className="flex flex-wrap items-center gap-1"
                              >
                                <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px]">
                                  {file.format.toUpperCase()}
                                </span>
                                <span className="text-[11px]">
                                  {file.label || file.path}
                                </span>
                                <code className="font-mono text-[10px] text-ink-muted">
                                  {file.path}
                                </code>
                              </span>
                            ))}
                          </span>
                        ) : (
                          "未声明外部配置文件槽位；直接通过工具卡片启动参数与看门狗运行"
                        )}
                      </ContractRow>
                      <ContractRow label="任务序列映射">
                        {contract.config.taskSequences.length > 0 ? (
                          <span className="flex flex-col gap-1">
                            {contract.config.taskSequences.map((seq, index) => (
                              <span
                                key={`${index}-${seq.label}`}
                                className="flex flex-wrap items-center gap-1"
                              >
                                <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px]">
                                  {seq.instanceMode}
                                </span>
                                <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px]">
                                  {seq.storageMode}
                                </span>
                                <span className="text-[11px]">
                                  {seq.label || "任务序列"}
                                </span>
                                {seq.pathTemplate ? (
                                  <code className="font-mono text-[10px] text-ink-muted">
                                    {seq.pathTemplate}
                                  </code>
                                ) : null}
                              </span>
                            ))}
                          </span>
                        ) : (
                          "未声明任务序列映射"
                        )}
                      </ContractRow>
                    </ContractCard>

                    <ContractCard title="[4] 日志与看门狗">
                      <ContractRow label="外部日志路径">
                        <ContractChipList
                          items={
                            contract.observation.externalLogPath
                              ? [
                                  contract.observation.externalLogPath,
                                  ...contract.observation.candidateLogPaths,
                                ]
                              : contract.observation.candidateLogPaths
                          }
                          empty="仅控制台 stdout/stderr 管道"
                        />
                        <span className="ml-1 text-[10px] text-ink-muted">
                          编码: {contract.observation.logEncoding}
                        </span>
                      </ContractRow>
                      <ContractRow label="完成关键词">
                        <ContractChipList items={contract.observation.completeKeywords} />
                      </ContractRow>
                      <ContractRow label="阻塞关键词">
                        <ContractChipList items={contract.observation.blockedKeywords} />
                      </ContractRow>
                      {contract.observation.noiseKeywords.length > 0 ? (
                        <ContractRow label="降噪过滤词">
                          <ContractChipList items={contract.observation.noiseKeywords} />
                        </ContractRow>
                      ) : null}
                      <ContractRow label="看门狗默认">
                        总超时 {contract.observation.watchdog.maxDurationMinutes}m ·
                        静默 {contract.observation.watchdog.logIdleMinutes}m · 最短运行{" "}
                        {contract.observation.watchdog.minRuntimeSeconds}s · 重试{" "}
                        {contract.observation.watchdog.maxRetries} · 策略{" "}
                        {contract.observation.watchdog.onStuckPolicy} · 正常退出码{" "}
                        {contract.observation.successExitCodes.join(",")}
                      </ContractRow>
                    </ContractCard>

                    <ContractCard title="[5] 进程特征">
                      <ContractRow label="关联原生进程">
                        <ContractChipList items={contract.process.associatedProcesses} />
                      </ContractRow>
                      <ContractRow label="解释器特征词">
                        <ContractChipList items={contract.process.processHints} />
                      </ContractRow>
                      <ContractRow label="游戏/模拟器联动">
                        {contract.process.requiresGameEnv
                          ? "联动所属游戏生命周期"
                          : "独立服务 (不启停游戏)"}
                      </ContractRow>
                      {contract.process.envEntries.length > 0 ? (
                        <ContractRow label="附加环境变量">
                          <ContractChipList items={contract.process.envEntries} />
                        </ContractRow>
                      ) : null}
                      {contract.process.windowTitleHints.length > 0 ? (
                        <ContractRow label="窗口标题提示">
                          <ContractChipList items={contract.process.windowTitleHints} />
                        </ContractRow>
                      ) : null}
                    </ContractCard>

                    <ContractCard title="[6] 接管能力">
                      <ContractRow label="前端接管模式">
                        {formatTakeoverMode(contract.takeover.takeoverMode)}
                        {contract.process.windowTitleHints.length > 0
                          ? ` · 标题提示 ${contract.process.windowTitleHints.join(", ")}`
                          : ""}
                      </ContractRow>
                      <ContractRow label="Web 服务">
                        {contract.takeover.webEnabled ? (
                          <>
                            <span className="text-status-success">已启用</span>
                            {" · "}拉起模式{" "}
                            {contract.takeover.launchMode === "cli"
                              ? "cli (独立服务)"
                              : "gui (宿主附带)"}
                            {" · "}
                            {contract.takeover.singleInstance
                              ? "单实例防冲突"
                              : "允许多开 (PID 绑定)"}
                            {contract.takeover.autoSyncUrl
                              ? " · 自动同步地址"
                              : ""}
                          </>
                        ) : (
                          "未声明内置 Web 服务 (web_service.enabled: false)"
                        )}
                      </ContractRow>
                      {contract.takeover.webEnabled ? (
                        <>
                          <ContractRow label="默认端口 / 模板">
                            <ContractChipList
                              items={[
                                contract.takeover.defaultPort > 0
                                  ? String(contract.takeover.defaultPort)
                                  : "未指定",
                                ...(contract.takeover.defaultWebUrlTemplate
                                  ? [contract.takeover.defaultWebUrlTemplate]
                                  : []),
                              ]}
                            />
                          </ContractRow>
                          {contract.takeover.portConfigPath ||
                          contract.takeover.portConfigField ||
                          contract.takeover.enabledConfigField ? (
                            <ContractRow label="配置读端口">
                              <ContractChipList
                                items={[
                                  contract.takeover.portConfigPath || "-",
                                  ...(contract.takeover.portConfigField
                                    ? [contract.takeover.portConfigField]
                                    : []),
                                  ...(contract.takeover.enabledConfigField
                                    ? [
                                        `开关: ${contract.takeover.enabledConfigField}`,
                                      ]
                                    : []),
                                ]}
                              />
                            </ContractRow>
                          ) : null}
                          <ContractRow label="防漂移回收端口">
                            <ContractChipList
                              items={contract.takeover.reclaimPorts}
                            />
                          </ContractRow>
                          <ContractRow label="嗅探候选端口">
                            <ContractChipList
                              items={contract.takeover.detectPorts}
                            />
                          </ContractRow>
                        </>
                      ) : null}
                    </ContractCard>

                    <ContractCard title="[7] 更新来源">
                      <ContractRow label="版本探测顺序">
                        <ContractChipList
                          items={
                            contract.versioning.probeOrder.length > 0
                              ? contract.versioning.probeOrder
                              : ["git_head"]
                          }
                        />
                      </ContractRow>
                      <ContractRow label="版本文件 / 字段">
                        <ContractChipList
                          items={[
                            ...contract.versioning.versionFiles,
                            ...(contract.versioning.versionField
                              ? [`字段: ${contract.versioning.versionField}`]
                              : []),
                            ...(contract.versioning.cliVersionFlag
                              ? [`CLI: ${contract.versioning.cliVersionFlag}`]
                              : []),
                          ]}
                        />
                      </ContractRow>
                      <ContractRow label="更新通道">
                        {contract.versioning.updateMethod}
                        {contract.versioning.githubRepo ? (
                          <code className="ml-1 font-mono text-[10px] text-status-success">
                            {contract.versioning.githubRepo}@
                            {contract.versioning.branch}
                          </code>
                        ) : (
                          <span className="ml-1 text-[10px] text-ink-muted">
                            未绑定远程仓库
                          </span>
                        )}
                      </ContractRow>
                    </ContractCard>
                  </div>
                </div>
              ) : null}

              {/* Raw YAML editor */}
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={yamlEditorId}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary"
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                    YAML 源码
                  </label>
                  {isDirty ? (
                    <span className="text-[10px] font-medium text-status-warning">
                      未保存修改
                    </span>
                  ) : null}
                </div>
                <textarea
                  id={yamlEditorId}
                  value={rawYaml}
                  onChange={(event) => setRawYaml(event.target.value)}
                  readOnly={isProtected}
                  spellCheck={false}
                  rows={18}
                  placeholder="在此编辑适配器 YAML 规范…"
                  aria-label="适配器 YAML 源码"
                  className="min-h-[320px] w-full resize-y rounded-lg bg-surface-3 p-3 font-mono text-xs leading-relaxed text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={() => {
                    void handleSave();
                  }}
                  className={PRIMARY_BTN_CLASS}
                >
                  {saving ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {saving ? "保存中…" : "保存适配器 YAML"}
                </button>

                {isDraft ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleRequestDiscardDraft}
                    className={GHOST_BTN_CLASS}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    丢弃草稿
                  </button>
                ) : null}

                {isDirty ? (
                  <button
                    type="button"
                    disabled={saving || isProtected}
                    onClick={() => setRawYaml(originalYaml)}
                    className={GHOST_BTN_CLASS}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    恢复原始 YAML
                  </button>
                ) : null}

                {canDelete ? (
                  <button
                    type="button"
                    disabled={saving || deleting}
                    onClick={() => setDeleteOpen(true)}
                    className={DANGER_BTN_CLASS}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    删除自定义覆盖
                  </button>
                ) : null}
              </div>

              {/* Directory Match Tester strip */}
              <div className="rounded-xl bg-surface-2 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-ink-secondary">
                    目录匹配测试
                  </p>
                  <span className="text-[10px] text-ink-subtle">
                    使用当前编辑器内 YAML（含未保存修改）即时测试
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <input
                    id={testRootInputId}
                    type="text"
                    value={testRootDir}
                    onChange={(event) => setTestRootDir(event.target.value)}
                    placeholder="例如 F:\\Tools\\my_script"
                    spellCheck={false}
                    autoComplete="off"
                    aria-label="用于匹配测试的本地目录"
                    className={`${INPUT_MONO_CLASS} min-w-[200px] flex-1`}
                  />
                  <button
                    type="button"
                    disabled={pickingDir === "test"}
                    onClick={() => {
                      void handlePickDir("test");
                    }}
                    className={TONAL_BTN_CLASS}
                  >
                    {pickingDir === "test" ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    浏览目录
                  </button>
                  <button
                    type="button"
                    disabled={testing || !activeId}
                    onClick={() => {
                      void handleTest();
                    }}
                    className={TONAL_BTN_CLASS}
                  >
                    {testing ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <FlaskConical
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                    )}
                    {testing ? "测试中…" : "用当前 YAML 测试匹配"}
                  </button>
                </div>

                {testError ? (
                  <p
                    className="mt-2.5 rounded-lg bg-surface-3 px-3 py-2 text-[11px] leading-5 text-status-danger"
                    role="status"
                  >
                    {testError}
                  </p>
                ) : null}

                {testResult ? (
                  <div className="mt-3 rounded-lg bg-surface-3 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-0.5 text-[11px] font-medium ${
                          testResult.matched === true
                            ? "text-status-success"
                            : "text-status-warning"
                        }`}
                      >
                        {testResult.matched === true ? (
                          <CheckCircle2
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        ) : (
                          <XCircle
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        )}
                        {testResult.matched === true ? "匹配成功" : "未匹配"}
                      </span>
                      <span className="text-[11px] text-ink-secondary">
                        已匹配签名{" "}
                        <span className="optical-tabular font-mono text-ink-primary">
                          {matchedSignatures.length} / {totalSignatures.length}
                        </span>
                      </span>
                      {testResult.root_dir ? (
                        <span className="min-w-0 truncate font-mono text-[10px] text-ink-subtle">
                          {testResult.root_dir}
                        </span>
                      ) : null}
                    </div>

                    {matchedSignatures.length > 0 ? (
                      <div className="mt-2.5">
                        <p className="text-[10px] text-ink-subtle">
                          命中签名
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {matchedSignatures.map((sig, index) => (
                            <span
                              key={`${index}-${sig}`}
                              className="rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-secondary"
                            >
                              {sig}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="min-w-0">
                        <p className="text-[10px] text-ink-subtle">
                          发现 CLI 可执行入口
                        </p>
                        {foundCliExecutables.length > 0 ? (
                          <ul className="mt-1 space-y-0.5">
                            {foundCliExecutables.map((exe, index) => (
                              <li
                                key={`${index}-${exe}`}
                                className="break-all font-mono text-[10px] text-ink-secondary"
                              >
                                {exe}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-1 text-[11px] text-ink-muted">—</p>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] text-ink-subtle">
                          发现 GUI 可执行入口
                        </p>
                        {foundGuiExecutables.length > 0 ? (
                          <ul className="mt-1 space-y-0.5">
                            {foundGuiExecutables.map((exe, index) => (
                              <li
                                key={`${index}-${exe}`}
                                className="break-all font-mono text-[10px] text-ink-secondary"
                              >
                                {exe}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-1 text-[11px] text-ink-muted">—</p>
                        )}
                      </div>
                    </div>

                    {diagnostics.length > 0 ? (
                      <div className="mt-2.5">
                        <p className="text-[10px] text-ink-subtle">诊断信息</p>
                        <ul className="mt-1 space-y-1">
                          {diagnostics.map((diagnostic, index) => (
                            <li
                              key={`${index}-${diagnostic}`}
                              className="flex items-start gap-2 text-[11px] leading-5 text-ink-secondary"
                            >
                              <span
                                className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink-subtle"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 break-words">
                                {diagnostic}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title={`删除自定义覆盖「${displayName}」？`}
        description="将删除该用户覆盖的 YAML 适配器文件，使用此适配器的脚本卡片可能回退到通用适配器。此操作不可撤销。"
        details={[`adapter_id: ${activeId}`]}
        confirmLabel="删除覆盖"
        tone="danger"
        busy={deleting}
        onConfirm={() => {
          void handleConfirmDelete();
        }}
        onCancel={() => {
          if (!deleting) setDeleteOpen(false);
        }}
      />

      <ConfirmDialog
        open={discardOpen}
        title="丢弃未保存的适配器草稿？"
        description="将放弃当前尚未保存的适配器 YAML 草稿，并返回已注册的适配器列表。此操作不可撤销。"
        details={[`adapter_id: ${activeId}`, "未保存的 YAML 修改将一并丢失"]}
        confirmLabel="丢弃草稿"
        tone="warning"
        onConfirm={() => {
          void handleDiscardDraft();
        }}
        onCancel={() => {
          setDiscardOpen(false);
        }}
      />
    </>
  );
}

export default AdapterCenterTab;
