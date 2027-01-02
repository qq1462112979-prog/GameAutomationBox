import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Boxes,
  CheckCircle2,
  CloudDownload,
  FileCode2,
  FlaskConical,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  createAdapterDraft,
  deleteAdapter,
  getAdapterDetail,
  pickDialogPath,
  saveAdapterYaml,
  testAdapter,
} from "../../api/client.js";
import type {
  AdapterDetailPayload,
  AdapterSummaryItem,
  AdapterTestResponse,
} from "../../api/types.js";
import { OpticalScrollArea } from "../../optical/react/index.js";
import { configStore, useAdapters } from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { Field, SectionGroup, describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabTabs, OpticalInput, OpticalTextarea, type GabTabItem } from "../ui/index.js";
import {
  AdapterContractPreview,
  formatModeLabel,
  formatTakeoverMode,
  resolveAdapterOrigin,
  type DraftProbeSummary,
} from "./AdapterContractPreview.js";
import { AdapterCatalogPanel } from "./AdapterCatalogPanel.js";

type AdapterFilter = "all" | "builtin" | "custom";
type PaneMode = "detail" | "builder" | "catalog";
type PickTarget = "draft" | "test";

function originBadgeTone(meta: {
  isBuiltin: boolean;
  isUserOverride: boolean;
}): "warning" | "running" | "neutral" {
  if (meta.isBuiltin) return meta.isUserOverride ? "warning" : "neutral";
  return "running";
}

const ADAPTER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const FILTER_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "all", label: "全部" },
  { id: "builtin", label: "内置" },
  { id: "custom", label: "自定义/覆写" },
];

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

/**
 * Adapter Center: built-in / overridden / custom spec viewer, raw YAML editor,
 * local-directory draft builder with explicit Cancel, dirty-state guard via `useConfirm()`,
 * and shared `<AdapterContractPreview>`.
 */
export function AdapterCenterTab() {
  const storeAdapters = useAdapters();
  const confirm = useConfirm();
  const toast = useToast();
  const baseId = useId();
  const detailSeqRef = useRef(0);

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
  const [probeSummary, setProbeSummary] = useState<DraftProbeSummary | null>(
    null
  );

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Builder form state
  const [draftAdapterId, setDraftAdapterId] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftRootDir, setDraftRootDir] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [builderPreview, setBuilderPreview] = useState<{
    adapterId: string;
    detail: AdapterDetailPayload | null;
    rawYaml: string;
    probeSummary: DraftProbeSummary | null;
  } | null>(null);

  // Directory match tester state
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
      const nextYaml =
        typeof nextDetail._raw_yaml === "string" ? nextDetail._raw_yaml : "";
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
    return configStore.refreshAdapters();
  }, []);

  // Bootstrap adapters from store/backend and auto-select the first adapter.
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      setListLoading(true);
      setListError(null);
      try {
        const items = await configStore.refreshAdapters();
        if (cancelled) return;
        const first = items[0];
        if (first) {
          setActiveId((prev) => {
            if (prev) return prev;
            void loadDetail(first.adapter_id);
            return first.adapter_id;
          });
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
    return storeAdapters.filter((item) => {
      if (filter === "builtin" && !item.is_builtin) return false;
      if (filter === "custom" && item.is_builtin && !item.is_user_override) {
        return false;
      }
      if (!needle) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.adapter_id.toLowerCase().includes(needle) ||
        (item.description ?? "").toLowerCase().includes(needle)
      );
    });
  }, [filter, query, storeAdapters]);

  const activeSummary = useMemo(
    () => storeAdapters.find((item) => item.adapter_id === activeId) ?? null,
    [activeId, storeAdapters]
  );

  // Combine detail + list summary so hardened origin fields are always authoritative.
  const effectiveOrigin = useMemo(
    () =>
      isDraft
        ? resolveAdapterOrigin({
            is_builtin: false,
            is_user_override: false,
            is_deletable: false,
            delete_action: "none",
          })
        : resolveAdapterOrigin(detail ?? activeSummary),
    [activeSummary, detail, isDraft]
  );

  const isDirty = rawYaml !== originalYaml;
  const hasUnsavedWork = mode === "detail" && (isDirty || isDraft);
  const isReadOnlyGeneric = activeId === "generic";

  const canSave =
    mode === "detail" &&
    Boolean(activeId) &&
    !isReadOnlyGeneric &&
    !saving &&
    rawYaml.trim().length > 0 &&
    (isDirty || isDraft);

  // Warn before closing browser/tab if YAML edits are unsaved.
  useEffect(() => {
    if (!hasUnsavedWork) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedWork]);

  const guardUnsavedEdits = useCallback(
    async (actionLabel: string): Promise<boolean> => {
      if (!hasUnsavedWork) return true;
      return confirm({
        title: "放弃未保存的 YAML 修改？",
        description: `当前适配器「${activeId || "草稿"}」存在未保存的修改，${actionLabel}将丢失这些更改。`,
        confirmLabel: "放弃并继续",
        cancelLabel: "留在当前页",
        tone: "danger",
      });
    },
    [activeId, confirm, hasUnsavedWork]
  );

  const handleSelect = useCallback(
    async (adapterId: string) => {
      if (mode === "detail" && adapterId === activeId && !isDraft) return;
      const ok = await guardUnsavedEdits("切换适配器");
      if (!ok) return;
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
    [activeId, guardUnsavedEdits, isDraft, loadDetail, mode]
  );

  const handleOpenBuilder = useCallback(async () => {
    const ok = await guardUnsavedEdits("新建适配器草稿");
    if (!ok) return;
    setMode("builder");
    setTestResult(null);
    setTestError(null);
  }, [guardUnsavedEdits]);

  const handleOpenCatalog = useCallback(async () => {
    const ok = await guardUnsavedEdits("浏览在线适配器目录");
    if (!ok) return;
    setMode("catalog");
  }, [guardUnsavedEdits]);

  const handleCancelBuilder = useCallback(async () => {
    const hasBuilderInput = Boolean(
      draftAdapterId.trim() ||
        draftName.trim() ||
        draftDescription.trim() ||
        draftRootDir.trim() ||
        builderPreview
    );
    if (hasBuilderInput) {
      const ok = await confirm({
        title: "取消新建适配器草稿？",
        confirmLabel: "确认取消",
        cancelLabel: "继续编辑",
        tone: "primary",
      });
      if (!ok) return;
    }
    setDraftAdapterId("");
    setDraftName("");
    setDraftDescription("");
    setDraftRootDir("");
    setBuilderPreview(null);
    setMode("detail");
    if (!activeId && storeAdapters[0]) {
      const firstId = storeAdapters[0].adapter_id;
      setActiveId(firstId);
      void loadDetail(firstId);
    }
  }, [
    activeId,
    builderPreview,
    confirm,
    draftAdapterId,
    draftDescription,
    draftName,
    draftRootDir,
    loadDetail,
    storeAdapters,
  ]);

  const handleEnterDraftEditor = useCallback(() => {
    if (!builderPreview) return;
    setActiveId(builderPreview.adapterId);
    setDetail(builderPreview.detail);
    setRawYaml(builderPreview.rawYaml);
    setOriginalYaml(builderPreview.rawYaml);
    setIsDraft(true);
    setProbeSummary(builderPreview.probeSummary);
    setDetailError(null);
    setTestResult(null);
    setTestError(null);
    if (draftRootDir.trim() && !testRootDir.trim()) {
      setTestRootDir(draftRootDir.trim());
    }
    setBuilderPreview(null);
    setMode("detail");
  }, [builderPreview, draftRootDir, testRootDir]);

  const handleSave = useCallback(async () => {
    if (!activeId || saving || isReadOnlyGeneric) return;
    setSaving(true);
    try {
      const res = await saveAdapterYaml(activeId, rawYaml);
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "保存适配器失败",
          description: res.error || res.message || activeId,
        });
        return;
      }
      toast.push({
        tone: "success",
        title: res.message || "适配器 YAML 已保存",
        description: `adapter_id: ${activeId}`,
      });
      setIsDraft(false);
      setProbeSummary(null);
      await Promise.all([
        refreshList(),
        configStore.refreshConfig().catch(() => null),
      ]);
      const nextDetail =
        res.adapter ??
        (await getAdapterDetail(activeId)
          .then((r) => (r.success !== false ? r.adapter ?? null : null))
          .catch(() => null));
      if (nextDetail) {
        const nextYaml =
          typeof nextDetail._raw_yaml === "string"
            ? nextDetail._raw_yaml
            : rawYaml;
        setDetail(nextDetail);
        setRawYaml(nextYaml);
        setOriginalYaml(nextYaml);
      } else {
        setOriginalYaml(rawYaml);
      }
    } catch (err) {
      toast.push({
        tone: "error",
        title: "保存适配器失败",
        description: describeError(err, activeId),
      });
    } finally {
      setSaving(false);
    }
  }, [activeId, isReadOnlyGeneric, rawYaml, refreshList, saving, toast]);

  const handleDeleteOrReset = useCallback(async () => {
    if (!activeId || deleting || isDraft || !effectiveOrigin.isDeletable) return;
    const isReset = effectiveOrigin.deleteAction === "reset";
    const displayLabel = detail?.name?.trim() || activeId;

    const confirmed = await confirm(
      isReset
        ? {
            title: `恢复内置默认「${displayLabel}」？`,
            description: "将移除自定义覆写并恢复内置默认规范。",
            details: [`adapter_id: ${activeId}`],
            confirmLabel: "恢复默认",
            cancelLabel: "取消",
            tone: "primary",
          }
        : {
            title: `删除自定义适配器「${displayLabel}」？`,
            description: "将永久删除该自定义适配器，不可撤销。",
            details: [`adapter_id: ${activeId}`],
            confirmLabel: "删除",
            cancelLabel: "取消",
            tone: "danger",
          }
    );
    if (!confirmed) return;

    setDeleting(true);
    try {
      const res = await deleteAdapter(activeId);
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: isReset ? "恢复默认失败" : "删除适配器失败",
          description: res.error || res.message || activeId,
        });
        return;
      }

      const actualAction = res.action ?? effectiveOrigin.deleteAction;
      toast.push({
        tone: "success",
        title:
          res.message ||
          (actualAction === "reset"
            ? "已恢复内置默认适配器"
            : "已删除自定义适配器"),
        description: `adapter_id: ${activeId}`,
      });

      const items = await refreshList();
      await configStore.refreshConfig().catch(() => null);
      setIsDraft(false);
      setProbeSummary(null);
      setTestResult(null);
      setTestError(null);

      if (actualAction === "reset") {
        // Show the restored built-in adapter immediately!
        if (res.adapter) {
          const restoredYaml =
            typeof res.adapter._raw_yaml === "string"
              ? res.adapter._raw_yaml
              : "";
          setDetail(res.adapter);
          setRawYaml(restoredYaml);
          setOriginalYaml(restoredYaml);
        } else {
          await loadDetail(activeId);
        }
        return;
      }

      const fallback =
        items.find((item) => item.adapter_id !== activeId) ?? items[0];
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
      toast.push({
        tone: "error",
        title: isReset ? "恢复默认失败" : "删除适配器失败",
        description: describeError(err, activeId),
      });
    } finally {
      setDeleting(false);
    }
  }, [
    activeId,
    confirm,
    deleting,
    detail?.name,
    effectiveOrigin.deleteAction,
    effectiveOrigin.isDeletable,
    isDraft,
    loadDetail,
    refreshList,
    toast,
  ]);

  const handleDiscardDraft = useCallback(async () => {
    const ok = await confirm({
      title: "丢弃未保存的适配器草稿？",
      details: [`adapter_id: ${activeId}`],
      confirmLabel: "丢弃草稿",
      cancelLabel: "取消",
      tone: "danger",
    });
    if (!ok) return;

    setIsDraft(false);
    setProbeSummary(null);
    setTestResult(null);
    setTestError(null);
    setDraftAdapterId("");
    setDraftName("");
    setDraftDescription("");
    setDraftRootDir("");
    const fallback = storeAdapters[0] ?? null;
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
    toast.push({
      tone: "info",
      title: "已丢弃未保存的适配器草稿",
    });
  }, [activeId, confirm, loadDetail, storeAdapters, toast]);

  const handlePickDir = useCallback(
    async (target: PickTarget) => {
      if (pickingDir) return;
      setPickingDir(target);
      const current = target === "draft" ? draftRootDir : testRootDir;
      try {
        const res = await pickDialogPath({
          mode: "folder",
          initial_dir: current.trim() || undefined,
          title:
            target === "draft"
              ? "选择脚本工具目录"
              : "选择用于匹配测试的本地目录",
        });
        if (res.success && res.path) {
          if (target === "draft") {
            setDraftRootDir(res.path);
          } else {
            setTestRootDir(res.path);
          }
        } else if (res.error) {
          toast.push({
            tone: "error",
            title: "选择目录失败",
            description: res.error,
          });
        }
      } catch (err) {
        toast.push({
          tone: "error",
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
      toast.push({
        tone: "error",
        title: "请填写 adapter_id",
        description: "例如 my_script，仅允许字母、数字、下划线与连字符。",
      });
      return;
    }
    if (!ADAPTER_ID_PATTERN.test(cleanId)) {
      toast.push({
        tone: "error",
        title: "adapter_id 格式非法",
        description:
          "仅允许字母、数字、下划线与连字符，且须以字母或数字开头（最多 64 位）。",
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
        toast.push({
          tone: "error",
          title: "生成 YAML 草稿失败",
          description: res.error || cleanId,
        });
        return;
      }
      const nextId = res.adapter_id || res.adapter?.adapter_id || cleanId;
      const nextYaml =
        typeof res.raw_yaml === "string"
          ? res.raw_yaml
          : res.adapter && typeof res.adapter._raw_yaml === "string"
            ? res.adapter._raw_yaml
            : "";

      setBuilderPreview({
        adapterId: nextId,
        detail: res.adapter ?? null,
        rawYaml: nextYaml,
        probeSummary: res.probe_summary ?? null,
      });
      toast.push({
        tone: "success",
        title: "已生成 YAML 草稿预览",
        description: `adapter_id: ${nextId} · 请确认契约摘要后进入 YAML 编辑并保存`,
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "生成 YAML 草稿失败",
        description: describeError(err, cleanId),
      });
    } finally {
      setDraftBusy(false);
    }
  }, [draftAdapterId, draftBusy, draftDescription, draftName, draftRootDir, toast]);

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
    detail?.execution_mode ||
    (isDraft ? probeSummary?.execution_mode : undefined);
  const displayTakeoverMode = detail?.takeover_mode;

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
    <div
      className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]"
      data-testid="adapter-center-tab"
    >
      {/* Left Pane: adapter list */}
      <aside className="gab-panel flex min-w-0 flex-col gap-3 overflow-hidden">
        <SectionGroup
          title="适配器"
          actions={
            <GabBadge size="sm" mono>
              {filteredAdapters.length} / {storeAdapters.length}
            </GabBadge>
          }
          className="px-3.5 pt-3"
          bodyClassName="space-y-3"
        >
          <div className="space-y-2.5 rounded-opt-md bg-surface-2 p-3">
            <OpticalInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索适配器名称或 ID"
              aria-label="搜索适配器"
              prefix={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
              className="text-xs"
            />

            <GabTabs
              items={FILTER_TAB_ITEMS}
              value={filter}
              onChange={(id) => setFilter(id as AdapterFilter)}
              variant="segmented"
              size="sm"
              ariaLabel="适配器来源筛选"
              className="w-full"
            />

            <div className="grid grid-cols-2 gap-2">
              <GabButton
                size="md"
                variant={mode === "catalog" ? "primary" : "secondary"}
                onClick={() => void handleOpenCatalog()}
                className="w-full"
              >
                <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
                在线目录
              </GabButton>
              <GabButton
                size="md"
                variant={mode === "builder" ? "primary" : "secondary"}
                onClick={() => void handleOpenBuilder()}
                className="w-full"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                生成新草稿
              </GabButton>
            </div>
          </div>

          {listError ? (
            <p className="rounded-opt-md bg-surface-2 px-3 py-2 text-[11px] leading-5 text-status-danger">
              {listError}
            </p>
          ) : null}

          {listLoading && storeAdapters.length === 0 ? (
            <div className="flex items-center gap-2 rounded-opt-md bg-surface-2 px-3 py-3 text-xs text-ink-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              正在加载适配器…
            </div>
          ) : filteredAdapters.length === 0 ? (
            <p className="rounded-opt-md bg-surface-2 px-3 py-4 text-[11px] leading-5 text-ink-muted">
              {storeAdapters.length === 0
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
                  const origin = resolveAdapterOrigin(item);
                  return (
                    <button
                      key={item.adapter_id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-selected={selected ? "true" : "false"}
                      onClick={() => void handleSelect(item.adapter_id)}
                      className="optical-luma-item flex w-full cursor-pointer items-center gap-2.5 rounded-opt-md px-2.5 py-2 text-left transition-colors duration-150"
                    >
                      <Boxes
                        className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-ink-primary">
                          {item.name || item.adapter_id}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-muted">
                          {item.adapter_id}
                        </span>
                      </span>
                      <GabBadge size="sm" tone={originBadgeTone(origin)}>
                        {origin.badgeLabel}
                      </GabBadge>
                    </button>
                  );
                })}
              </div>
            </OpticalScrollArea>
          )}
        </SectionGroup>
      </aside>

      {/* Right Pane: Online Catalog, Draft Builder, or Adapter Detail & YAML Editor */}
      <section className="gab-panel min-w-0 overflow-hidden">
        {mode === "catalog" ? (
          <AdapterCatalogPanel
            onAdaptersChanged={() => {
              void refreshList();
            }}
          />
        ) : mode === "builder" ? (
          <>
            <SectionGroup
              title="生成新适配器草稿"
              className="px-4 pt-3"
              actions={
                <GabButton
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleCancelBuilder()}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  取消
                </GabButton>
              }
              bodyClassName="space-y-4 pb-4"
            >
              <div className="space-y-4 rounded-opt-md bg-surface-2 p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    label={
                      <span>
                        适配器 ID{" "}
                        <code className="font-mono text-[10px] text-ink-muted">
                          adapter_id
                        </code>
                      </span>
                    }
                    htmlFor={draftIdInputId}
                    required
                  >
                    <OpticalInput
                      id={draftIdInputId}
                      type="text"
                      surface="z3"
                      value={draftAdapterId}
                      onChange={(event) => setDraftAdapterId(event.target.value)}
                      placeholder="my_script"
                      spellCheck={false}
                      autoComplete="off"
                      className="font-mono text-xs"
                    />
                  </Field>

                  <Field label="显示名称" htmlFor={draftNameInputId}>
                    <OpticalInput
                      id={draftNameInputId}
                      type="text"
                      surface="z3"
                      value={draftName}
                      onChange={(event) => setDraftName(event.target.value)}
                      placeholder="例如：我的自动化脚本"
                      className="text-xs"
                    />
                  </Field>
                </div>

                <Field label="描述" htmlFor={draftDescInputId}>
                  <OpticalTextarea
                    id={draftDescInputId}
                    surface="z3"
                    value={draftDescription}
                    onChange={(event) => setDraftDescription(event.target.value)}
                    rows={2}
                    placeholder="简要说明该适配器面向的脚本工具与识别特征"
                    className="min-h-[56px] text-xs"
                  />
                </Field>

                <Field label="本地工具目录（可选）" htmlFor={draftRootInputId}>
                  <div className="flex items-center gap-2">
                    <OpticalInput
                      id={draftRootInputId}
                      type="text"
                      surface="z3"
                      value={draftRootDir}
                      onChange={(event) => setDraftRootDir(event.target.value)}
                      placeholder="例如 F:\Tools\my_script"
                      spellCheck={false}
                      autoComplete="off"
                      wrapperClassName="min-w-0 max-w-lg flex-1"
                      className="font-mono text-xs"
                    />
                    <GabButton
                      size="md"
                      variant="secondary"
                      disabled={pickingDir === "draft"}
                      onClick={() => void handlePickDir("draft")}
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
                    </GabButton>
                  </div>
                </Field>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <GabButton
                    size="md"
                    variant="ghost"
                    disabled={draftBusy}
                    onClick={() => void handleCancelBuilder()}
                  >
                    取消
                  </GabButton>
                  <GabButton
                    size="md"
                    variant="primary"
                    disabled={draftBusy}
                    onClick={() => void handleGenerateDraft()}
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
                  </GabButton>
                </div>
              </div>

              {builderPreview ? (
                <div className="space-y-3">
                  <AdapterContractPreview
                    detail={builderPreview.detail}
                    activeId={builderPreview.adapterId}
                    probeSummary={builderPreview.probeSummary}
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2 rounded-opt-md bg-surface-2 p-3">
                    <GabButton
                      size="md"
                      variant="ghost"
                      onClick={() => setBuilderPreview(null)}
                    >
                      清空预览
                    </GabButton>
                    <GabButton
                      size="md"
                      variant="primary"
                      onClick={handleEnterDraftEditor}
                    >
                      <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                      进入 YAML 编辑器
                    </GabButton>
                  </div>
                </div>
              ) : null}
            </SectionGroup>
          </>
        ) : detailLoading && !detail && !isDraft ? (
          <div className="m-4 flex items-center gap-2 rounded-opt-md bg-surface-2 px-4 py-6 text-xs text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在加载适配器详情…
          </div>
        ) : detailError && !detail && !isDraft ? (
          <div className="m-4 rounded-opt-md bg-surface-2 px-4 py-5">
            <p className="text-xs font-medium text-status-danger">
              加载适配器详情失败
            </p>
            <p className="mt-1 text-[11px] leading-5 text-ink-secondary">
              {detailError}
            </p>
          </div>
        ) : !activeId && !isDraft ? (
          <div className="m-4 rounded-opt-md bg-surface-2 px-4 py-6 text-xs leading-5 text-ink-muted">
            请从左侧选择一个适配器查看 YAML 规范，或点击「生成新草稿」创建自定义适配器。
          </div>
        ) : (
          <>
            <SectionGroup
              title={displayName}
              className="px-4 pt-3"
              actions={
                <>
                  <GabBadge size="sm">
                    执行模式 · {formatModeLabel(displayExecutionMode)}
                  </GabBadge>
                  <GabBadge size="sm">
                    接管模式 · {formatTakeoverMode(displayTakeoverMode)}
                  </GabBadge>
                </>
              }
              bodyClassName="space-y-4 pb-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <GabBadge size="sm" tone={originBadgeTone(effectiveOrigin)}>
                  {effectiveOrigin.badgeLabel}
                </GabBadge>
                {isDraft ? (
                  <GabBadge size="sm" tone="warning">
                    草稿未保存
                  </GabBadge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-ink-muted">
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

              {isReadOnlyGeneric ? (
                <p className="text-xs text-ink-muted">
                  <span className="font-mono text-ink-primary">generic</span>{" "}
                  为受保护的只读基准适配器。
                </p>
              ) : effectiveOrigin.isBuiltin && !effectiveOrigin.isUserOverride ? (
                <p className="text-xs text-ink-muted">
                  内置适配器：保存后生成用户覆写，可随时恢复默认。
                </p>
              ) : null}

              {/* Shared 7-dimension contract preview & optional probe summary */}
              <AdapterContractPreview
                detail={detail}
                activeId={activeId}
                probeSummary={isDraft ? probeSummary : null}
              />

              {/* Raw YAML editor */}
              <div className="rounded-opt-md bg-surface-2 p-3.5">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={yamlEditorId}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary"
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                    YAML 源码
                  </label>
                  {isDirty ? (
                    <GabBadge size="sm" tone="warning">
                      未保存修改
                    </GabBadge>
                  ) : null}
                </div>
                <OpticalTextarea
                  id={yamlEditorId}
                  value={rawYaml}
                  onChange={(event) => setRawYaml(event.target.value)}
                  readOnly={isReadOnlyGeneric}
                  spellCheck={false}
                  rows={18}
                  placeholder="在此编辑适配器 YAML 规范…"
                  aria-label="适配器 YAML 源码"
                  className="min-h-[320px] font-mono text-xs leading-relaxed"
                />
              </div>

              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2">
                <GabButton
                  size="md"
                  variant="primary"
                  disabled={!canSave}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {saving
                    ? "保存中…"
                    : effectiveOrigin.isBuiltin && !isReadOnlyGeneric
                      ? "保存为自定义覆写"
                      : "保存适配器 YAML"}
                </GabButton>

                {isDraft ? (
                  <GabButton
                    size="md"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => void handleDiscardDraft()}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    丢弃草稿
                  </GabButton>
                ) : null}

                {isDirty ? (
                  <GabButton
                    size="md"
                    variant="ghost"
                    disabled={saving || isReadOnlyGeneric}
                    onClick={() => setRawYaml(originalYaml)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    恢复原始 YAML
                  </GabButton>
                ) : null}

                {!isDraft &&
                effectiveOrigin.isDeletable &&
                effectiveOrigin.deleteAction === "reset" ? (
                  <GabButton
                    size="md"
                    variant="secondary"
                    disabled={saving || deleting}
                    onClick={() => void handleDeleteOrReset()}
                  >
                    {deleting ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    恢复默认
                  </GabButton>
                ) : null}

                {!isDraft &&
                effectiveOrigin.isDeletable &&
                effectiveOrigin.deleteAction === "delete" ? (
                  <GabButton
                    size="md"
                    variant="danger"
                    disabled={saving || deleting}
                    onClick={() => void handleDeleteOrReset()}
                  >
                    {deleting ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    删除
                  </GabButton>
                ) : null}
              </div>

              {/* Directory Match Tester */}
              <div className="rounded-opt-md bg-surface-2 p-3.5">
                <p className="text-xs font-medium text-ink-secondary">
                  目录匹配测试
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <OpticalInput
                    id={testRootInputId}
                    type="text"
                    surface="z3"
                    value={testRootDir}
                    onChange={(event) => setTestRootDir(event.target.value)}
                    placeholder="例如 F:\Tools\my_script"
                    spellCheck={false}
                    autoComplete="off"
                    aria-label="用于匹配测试的本地目录"
                    wrapperClassName="min-w-[200px] max-w-lg flex-1"
                    className="font-mono text-xs"
                  />
                  <GabButton
                    size="md"
                    variant="secondary"
                    disabled={pickingDir === "test"}
                    onClick={() => void handlePickDir("test")}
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
                  </GabButton>
                  <GabButton
                    size="md"
                    variant="secondary"
                    disabled={testing || !activeId}
                    onClick={() => void handleTest()}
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
                  </GabButton>
                </div>

                {testError ? (
                  <p
                    className="mt-2.5 rounded-opt-sm bg-surface-3 px-3 py-2 text-[11px] leading-5 text-status-danger"
                    role="status"
                  >
                    {testError}
                  </p>
                ) : null}

                {testResult ? (
                  <div className="mt-3 rounded-opt-sm bg-surface-3 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <GabBadge
                        size="sm"
                        tone={
                          testResult.matched === true ? "success" : "warning"
                        }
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
                      </GabBadge>
                      <span className="text-[11px] text-ink-secondary">
                        已匹配签名{" "}
                        <span className="optical-tabular font-mono text-ink-primary">
                          {matchedSignatures.length} / {totalSignatures.length}
                        </span>
                      </span>
                      {testResult.root_dir ? (
                        <span className="min-w-0 truncate font-mono text-[10px] text-ink-muted">
                          {testResult.root_dir}
                        </span>
                      ) : null}
                    </div>

                    {matchedSignatures.length > 0 ? (
                      <div className="mt-2.5">
                        <p className="text-[10px] text-ink-muted">命中签名</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {matchedSignatures.map((sig, index) => (
                            <GabBadge key={`${index}-${sig}`} size="sm" mono>
                              {sig}
                            </GabBadge>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="min-w-0">
                        <p className="text-[10px] text-ink-muted">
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
                        <p className="text-[10px] text-ink-muted">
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
                        <p className="text-[10px] text-ink-muted">诊断信息</p>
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
            </SectionGroup>
          </>
        )}
      </section>
    </div>
  );
}

export default AdapterCenterTab;
