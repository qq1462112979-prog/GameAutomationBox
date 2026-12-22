import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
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
import { useGabToast } from "../../store/realtimeStore.js";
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
  "h-8 w-full rounded-opt-md bg-surface-3 px-2.5 text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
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
  return mode?.trim() || "—";
}

/**
 * Phase 2C Adapter Center: built-in & user-override spec viewer, raw YAML editor,
 * local-directory draft builder, and directory match tester.
 */
export function AdapterCenterTab() {
  const toast = useGabToast();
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
    } catch (err) {
      toast({
        type: "error",
        title: "保存适配器失败",
        description: describeError(err, activeId),
      });
    } finally {
      setSaving(false);
    }
  }, [activeId, rawYaml, refreshList, saving, toast]);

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
  }, [activeId, canDelete, deleting, loadDetail, refreshList, toast]);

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
                className="optical-luma-list space-y-0.5"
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
                      className="optical-luma-item flex w-full cursor-pointer items-center gap-2.5 rounded-opt-sm px-2.5 py-2 text-left"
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
                  className="w-full resize-y rounded-opt-md bg-surface-3 px-2.5 py-2 text-xs leading-relaxed text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover"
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
                  className="min-h-[320px] w-full resize-y rounded-opt-md bg-surface-3 p-3 font-mono text-xs leading-relaxed text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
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
                    className="mt-2.5 rounded-opt-md bg-surface-3 px-3 py-2 text-[11px] leading-5 text-status-danger"
                    role="status"
                  >
                    {testError}
                  </p>
                ) : null}

                {testResult ? (
                  <div className="mt-3 rounded-opt-md bg-surface-3 p-3">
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
    </>
  );
}

export default AdapterCenterTab;
