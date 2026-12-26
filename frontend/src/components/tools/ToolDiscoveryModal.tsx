import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FolderOpen, RefreshCw } from "lucide-react";
import {
  getAdapters,
  importLocalDiscovery,
  inspectDiscoveryCandidate,
  openLocalToolsDir,
  scanLocalDiscovery,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  LocalDiscoveryCandidate,
  LocalDiscoveryImportItem,
} from "../../api/types.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { configStore, useAdapters } from "../../store/index.js";
import { ModalShell, useToast } from "../overlay/index.js";
import {
  describeError,
  Field,
  OpticalCheckbox,
  SwitchRow,
} from "../ui/FormPrimitives.js";
import { GabButton, OpticalInput } from "../ui/index.js";

export interface ToolDiscoveryModalProps {
  open: boolean;
  games: readonly GameEntry[];
  onImported?: (importedGameId?: string) => void;
  onClose: () => void;
}

interface CandidateDraft {
  selected: boolean;
  name: string;
  gameId: string;
  adapterId: string;
}

const AUTO_ADAPTER_VALUE = "__auto__";
const AUTO_ADAPTER_LABEL = "自动识别适配器";

function formatExecutionMode(mode: string | undefined): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (normalized === "cli") return "CLI";
  if (normalized === "config_driven") return "配置驱动";
  if (normalized === "gui_observe") return "GUI 观测";
  return mode?.trim() ?? "";
}

function summarizeDetectedEntries(candidate: LocalDiscoveryCandidate): string {
  const parts: string[] = [];
  if (candidate.cli_exec_path) parts.push(`CLI: ${candidate.cli_exec_path}`);
  if (
    candidate.gui_exec_path &&
    candidate.gui_exec_path !== candidate.cli_exec_path
  ) {
    parts.push(`GUI: ${candidate.gui_exec_path}`);
  }
  if (candidate.web_ui_url) parts.push(`Web: ${candidate.web_ui_url}`);
  return parts.join(" · ");
}

/**
 * Local `tools/` directory discovery and batch import modal backed by `ModalShell`.
 */
export function ToolDiscoveryModal({
  open,
  games,
  onImported,
  onClose,
}: ToolDiscoveryModalProps) {
  const baseId = useId();
  const scanRequestRef = useRef(0);
  const adapterInspectSeqRef = useRef<Record<string, number>>({});

  const toast = useToast();
  const storeAdapters = useAdapters();

  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [openingDir, setOpeningDir] = useState(false);
  const [toolsDir, setToolsDir] = useState("");
  const [candidates, setCandidates] = useState<LocalDiscoveryCandidate[]>([]);
  const [adapters, setAdapters] = useState<AdapterSummaryItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, CandidateDraft>>({});
  const [inspecting, setInspecting] = useState<Record<string, boolean>>({});
  const [showManaged, setShowManaged] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const runScan = useCallback(async () => {
    const requestId = ++scanRequestRef.current;
    adapterInspectSeqRef.current = {};
    setInspecting({});
    setScanError(null);
    setLoading(true);
    try {
      const [scanResult, adaptersResult] = await Promise.allSettled([
        scanLocalDiscovery(),
        getAdapters(),
      ]);
      if (scanRequestRef.current !== requestId) return;

      if (
        adaptersResult.status === "fulfilled" &&
        adaptersResult.value.success !== false
      ) {
        const nextAdapters = adaptersResult.value.adapters;
        setAdapters(Array.isArray(nextAdapters) ? nextAdapters : []);
      }

      if (scanResult.status === "rejected") {
        setScanError(describeError(scanResult.reason, "扫描 tools/ 目录失败"));
        return;
      }
      const scan = scanResult.value;
      if (scan.success === false) {
        setScanError("扫描 tools/ 目录失败");
        return;
      }

      setToolsDir(scan.tools_dir || "");
      const items = Array.isArray(scan.items) ? scan.items : [];
      setCandidates(items);
      const computedUnmanaged = items.reduce(
        (count, item) => count + (item.already_managed ? 0 : 1),
        0
      );
      const unmanaged =
        typeof scan.unmanaged_count === "number"
          ? scan.unmanaged_count
          : computedUnmanaged;
      const managed =
        typeof scan.managed_count === "number"
          ? scan.managed_count
          : items.length - computedUnmanaged;
      if (unmanaged === 0 && managed > 0) {
        setShowManaged(true);
      }

      setDrafts((prev) => {
        const next: Record<string, CandidateDraft> = {};
        for (const item of items) {
          const previous = prev[item.folder_name];
          next[item.folder_name] = previous
            ? { ...previous }
            : {
                selected: !item.already_managed,
                name: item.suggested_name || item.folder_name,
                gameId: item.suggested_game_id || "",
                adapterId: item.adapter_id || "",
              };
        }
        return next;
      });
    } finally {
      if (scanRequestRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowManaged(false);
    setCandidates([]);
    setDrafts({});
    setAdapters(storeAdapters);
    setToolsDir("");
    setScanError(null);
    setInspecting({});
    setImporting(false);
    setOpeningDir(false);
    void runScan();
    return () => {
      scanRequestRef.current += 1;
      adapterInspectSeqRef.current = {};
    };
  }, [open, runScan, storeAdapters]);

  const updateDraft = useCallback(
    (folderName: string, patch: Partial<CandidateDraft>) => {
      setDrafts((prev) => {
        const current = prev[folderName];
        if (!current) return prev;
        return { ...prev, [folderName]: { ...current, ...patch } };
      });
    },
    []
  );

  const handleAdapterChange = useCallback(
    async (candidate: LocalDiscoveryCandidate, nextAdapterId: string) => {
      const folder = candidate.folder_name;
      updateDraft(folder, { adapterId: nextAdapterId });
      const seq = (adapterInspectSeqRef.current[folder] ?? 0) + 1;
      adapterInspectSeqRef.current[folder] = seq;
      setInspecting((prev) => ({ ...prev, [folder]: true }));
      const explicitAdapterId =
        nextAdapterId && nextAdapterId !== AUTO_ADAPTER_VALUE
          ? nextAdapterId
          : undefined;
      try {
        const res = await inspectDiscoveryCandidate(folder, explicitAdapterId);
        if (adapterInspectSeqRef.current[folder] !== seq) return;
        if (!res.success || !res.item) {
          toast.push({
            tone: "warning",
            title: "重新探测候选脚本失败",
            description: folder,
          });
          return;
        }
        const refreshed = res.item;
        setCandidates((prev) =>
          prev.map((item) => (item.folder_name === folder ? refreshed : item))
        );
        setDrafts((prev) => {
          const current = prev[folder];
          if (!current) return prev;
          const previousSuggested =
            candidate.suggested_name || candidate.folder_name;
          const nextSuggested =
            refreshed.suggested_name || refreshed.folder_name;
          const shouldRefreshName =
            !current.name.trim() ||
            current.name === previousSuggested ||
            current.name === candidate.folder_name ||
            current.name === refreshed.folder_name;
          return {
            ...prev,
            [folder]: {
              ...current,
              name: shouldRefreshName ? nextSuggested : current.name,
              adapterId:
                refreshed.adapter_id ||
                (nextAdapterId === AUTO_ADAPTER_VALUE ? "" : nextAdapterId) ||
                current.adapterId,
            },
          };
        });
      } catch (error) {
        if (adapterInspectSeqRef.current[folder] !== seq) return;
        toast.push({
          tone: "error",
          title: "重新探测候选脚本失败",
          description: describeError(error, folder),
        });
      } finally {
        if (adapterInspectSeqRef.current[folder] === seq) {
          setInspecting((prev) => {
            const next = { ...prev };
            delete next[folder];
            return next;
          });
        }
      }
    },
    [toast, updateDraft]
  );

  const handleOpenDir = useCallback(async () => {
    if (openingDir) return;
    setOpeningDir(true);
    try {
      const res = await openLocalToolsDir();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "打开 tools 目录失败",
          description: res.error || res.message || "未知错误",
        });
        return;
      }
      if (res.tools_dir) setToolsDir(res.tools_dir);
      toast.push({
        tone: "success",
        title: "已打开本地 tools/ 目录",
        description: res.tools_dir || toolsDir || "tools/",
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "打开 tools 目录失败",
        description: describeError(error, "无法打开本地目录"),
      });
    } finally {
      setOpeningDir(false);
    }
  }, [openingDir, toast, toolsDir]);

  const gameOptions = useMemo<readonly OpticalSelectOption[]>(
    () => [
      { value: "", label: "未归类脚本" },
      ...games.map((game) => ({ value: game.id, label: game.name || game.id })),
    ],
    [games]
  );

  const effectiveAdapters = adapters.length > 0 ? adapters : storeAdapters;

  const adapterBaseOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: AUTO_ADAPTER_VALUE, label: AUTO_ADAPTER_LABEL },
    ];
    for (const adapter of effectiveAdapters) {
      const id = (adapter.adapter_id || "").trim();
      if (!id) continue;
      const name = (adapter.name || "").trim();
      options.push({
        value: id,
        label: name && name !== id ? `${name} (${id})` : name || id,
      });
    }
    return options;
  }, [effectiveAdapters]);

  const buildAdapterOptions = useCallback(
    (currentAdapterId: string): readonly OpticalSelectOption[] => {
      const trimmed = currentAdapterId.trim();
      if (
        !trimmed ||
        adapterBaseOptions.some((option) => option.value === trimmed)
      ) {
        return adapterBaseOptions;
      }
      const [first, ...rest] = adapterBaseOptions;
      return first
        ? [first, { value: trimmed, label: trimmed }, ...rest]
        : [{ value: trimmed, label: trimmed }];
    },
    [adapterBaseOptions]
  );

  const visibleCandidates = useMemo(() => {
    const list = showManaged
      ? candidates
      : candidates.filter((item) => !item.already_managed);
    return list
      .slice()
      .sort((a, b) => Number(a.already_managed) - Number(b.already_managed));
  }, [candidates, showManaged]);

  const unmanagedCount = useMemo(
    () =>
      candidates.reduce(
        (count, item) => count + (item.already_managed ? 0 : 1),
        0
      ),
    [candidates]
  );
  const managedCount = candidates.length - unmanagedCount;

  const selectedCount = useMemo(
    () =>
      candidates.reduce(
        (count, item) => count + (drafts[item.folder_name]?.selected ? 1 : 0),
        0
      ),
    [candidates, drafts]
  );

  const handleSelectAllUnmanaged = useCallback(() => {
    const unmanagedFolders = new Set(
      candidates
        .filter((item) => !item.already_managed)
        .map((item) => item.folder_name)
    );
    setDrafts((prev) => {
      const next: Record<string, CandidateDraft> = {};
      for (const [folder, draft] of Object.entries(prev)) {
        next[folder] = unmanagedFolders.has(folder)
          ? { ...draft, selected: true }
          : draft;
      }
      return next;
    });
  }, [candidates]);

  const handleClearSelection = useCallback(() => {
    setDrafts((prev) => {
      const next: Record<string, CandidateDraft> = {};
      for (const [folder, draft] of Object.entries(prev)) {
        next[folder] = { ...draft, selected: false };
      }
      return next;
    });
  }, []);

  const handleImport = useCallback(async () => {
    if (importing) return;
    const items: LocalDiscoveryImportItem[] = [];
    for (const candidate of candidates) {
      const draft = drafts[candidate.folder_name];
      if (!draft?.selected) continue;
      const trimmedName = draft.name.trim();
      const item: LocalDiscoveryImportItem = {
        folder_name: candidate.folder_name,
        name: trimmedName || candidate.suggested_name || candidate.folder_name,
        game_id: draft.gameId,
      };
      if (draft.adapterId && draft.adapterId !== AUTO_ADAPTER_VALUE) {
        item.adapter_id = draft.adapterId;
      }
      items.push(item);
    }
    if (items.length === 0) {
      toast.warning("请至少勾选一个脚本目录");
      return;
    }

    setImporting(true);
    try {
      const res = await importLocalDiscovery(items);
      const imported = Array.isArray(res.imported) ? res.imported : [];
      const errors = Array.isArray(res.errors) ? res.errors : [];
      const importedCount =
        imported.length > 0 ? imported.length : res.imported_count || 0;

      if (importedCount <= 0) {
        const firstError = errors[0]?.error || "未知错误";
        toast.push({
          tone: "error",
          title: "批量导入失败",
          description: firstError,
        });
        return;
      }

      await configStore.refreshAll({ force: true });
      const firstImported = imported[0];
      const firstGameId = firstImported?.game_id || undefined;

      if (errors.length > 0) {
        const errorSummary = errors
          .slice(0, 3)
          .map(
            (item) =>
              `${item.folder_name || "未知目录"}：${item.error || "导入失败"}`
          )
          .join("；");
        const suffix = errors.length > 3 ? " 等" : "";
        toast.push({
          tone: "warning",
          title: `已导入 ${importedCount} 个脚本，${errors.length} 项失败`,
          description: `${errorSummary}${suffix}`,
        });
      } else {
        toast.push({
          tone: "success",
          title: `已成功导入 ${importedCount} 个本地脚本`,
          description: "已保存为便携相对路径并纳入脚本库",
        });
      }

      onImported?.(firstGameId);
      onClose();
    } catch (error) {
      toast.push({
        tone: "error",
        title: "批量导入失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setImporting(false);
    }
  }, [candidates, drafts, importing, onClose, onImported, toast]);

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="lg"
      heightMode="fixed"
      busy={importing}
      eyebrow="LOCAL TOOLS DISCOVERY · 本地脚本发现"
      title="发现本地 tools/ 目录脚本"
      bodyClassName="space-y-3"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs text-ink-secondary">
              已选
              <span className="optical-tabular inline-block min-w-[2ch] text-center font-mono text-xs font-medium text-ink-primary">
                {selectedCount}
              </span>
              项
            </span>
            <GabButton
              size="md"
              variant="ghost"
              onClick={handleSelectAllUnmanaged}
              disabled={loading || importing || unmanagedCount === 0}
            >
              全选未纳管
            </GabButton>
            <GabButton
              size="md"
              variant="ghost"
              onClick={handleClearSelection}
              disabled={importing || selectedCount === 0}
            >
              清空选择
            </GabButton>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <GabButton size="md" variant="secondary" onClick={onClose} disabled={importing}>
              关闭
            </GabButton>
            <GabButton
              size="md"
              variant="primary"
              onClick={() => void handleImport()}
              disabled={loading || importing || selectedCount === 0}
            >
              {importing ? "正在导入…" : `批量导入 (${selectedCount})`}
            </GabButton>
          </div>
        </div>
      }
    >
      <div className="rounded-opt-md bg-surface-3/45 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-ink-muted">扫描目录</p>
            <p
              className="mt-1 break-all font-mono text-xs text-ink-primary"
              title={toolsDir || "tools/"}
            >
              {toolsDir || "tools/"}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <GabButton
              size="md"
              variant="secondary"
              onClick={() => void handleOpenDir()}
              disabled={openingDir || importing}
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              打开 tools 目录
            </GabButton>
            <GabButton
              size="md"
              variant="secondary"
              onClick={() => void runScan()}
              disabled={loading || importing}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {loading ? "扫描中…" : "重新扫描"}
            </GabButton>
          </div>
        </div>
        <p className="mt-2 text-xs leading-4 text-ink-muted">
          共{" "}
          <span className="optical-tabular font-mono text-ink-secondary">
            {candidates.length}
          </span>{" "}
          个子目录 · 待纳入{" "}
          <span className="optical-tabular font-mono text-ink-secondary">
            {unmanagedCount}
          </span>{" "}
          · 已纳管{" "}
          <span className="optical-tabular font-mono text-ink-secondary">
            {managedCount}
          </span>
        </p>
      </div>

      <div className="rounded-opt-md bg-surface-3/45 px-3.5 py-1">
        <SwitchRow
          label="显示已纳管目录"
          checked={showManaged}
          onChange={setShowManaged}
        />
      </div>

      {scanError ? (
        <div
          className="rounded-opt-md bg-surface-3/45 px-3.5 py-2.5 text-xs leading-5 text-status-danger"
          role="alert"
        >
          扫描失败：{scanError}
        </div>
      ) : null}

      {loading && candidates.length === 0 ? (
        <div className="rounded-opt-md bg-surface-3/45 px-4 py-8 text-center">
          <p className="text-xs font-medium text-ink-primary">
            正在扫描 tools/ 目录并探测适配器…
          </p>
        </div>
      ) : scanError && candidates.length === 0 ? (
        <div className="rounded-opt-md bg-surface-3/45 px-4 py-8 text-center">
          <p className="text-xs font-medium text-status-danger">
            扫描 tools/ 目录失败
          </p>
          <p className="mt-1.5 break-all text-xs leading-4 text-ink-muted">
            {scanError}
          </p>
          <GabButton
            size="md"
            variant="secondary"
            className="mt-3"
            onClick={() => void runScan()}
          >
            重试扫描
          </GabButton>
        </div>
      ) : visibleCandidates.length === 0 ? (
        <div className="rounded-opt-md bg-surface-3/45 px-4 py-8 text-center">
          <p className="text-xs font-medium text-ink-primary">
            {candidates.length > 0
              ? "所有本地脚本目录均已纳入管理"
              : "tools/ 目录下暂无可纳管的脚本子目录"}
          </p>
          <p className="mt-1.5 text-xs leading-5 text-ink-muted">
            {candidates.length > 0
              ? "开启上方「显示已纳管目录」可为已纳管目录派生流程卡片。"
              : "请将脚本文件夹放入 tools/ 后重新扫描。"}
          </p>
          {candidates.length === 0 ? (
            <GabButton
              size="md"
              variant="secondary"
              className="mt-3"
              onClick={() => void handleOpenDir()}
              disabled={openingDir}
            >
              打开 tools 目录
            </GabButton>
          ) : null}
        </div>
      ) : (
        <div className="divide-y divide-divider rounded-opt-lg bg-surface-1">
          {visibleCandidates.map((candidate, index) => {
            const draft = drafts[candidate.folder_name];
            const selected = draft?.selected ?? false;
            const inspectingFolder = Boolean(inspecting[candidate.folder_name]);
            const managedToolCount = candidate.managed_tools?.length ?? 0;
            const detectedSummary = summarizeDetectedEntries(candidate);
            const modeLabel = formatExecutionMode(candidate.execution_mode);
            const hasVersion = Boolean(
              candidate.current_version && candidate.current_version !== "未知"
            );
            const showFields =
              Boolean(draft) && (selected || !candidate.already_managed);
            const nameInputId = `${baseId}-name-${index}`;
            const gameValue = draft?.gameId ?? "";
            const adapterValue = draft?.adapterId ?? "";
            const adapterDisabled = loading || importing || inspectingFolder;

            return (
              <div
                key={candidate.folder_name}
                className="px-3.5 py-3"
              >
                <div className="flex items-start gap-3">
                  <OpticalCheckbox
                    checked={selected}
                    onChange={(next) =>
                      updateDraft(candidate.folder_name, {
                        selected: next,
                      })
                    }
                    disabled={!draft || loading || importing}
                    ariaLabel={`选择导入目录 ${candidate.folder_name}`}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="min-w-0 break-all font-mono text-xs font-medium text-ink-primary">
                        {candidate.folder_name}
                      </span>
                      {candidate.already_managed ? (
                        <span className="gab-badge gab-badge-gray gab-badge-sm">
                          已纳管
                          {managedToolCount > 0
                            ? ` · ${managedToolCount} 卡`
                            : ""}
                        </span>
                      ) : (
                        <span className="gab-badge gab-badge-blue gab-badge-sm">
                          待纳入
                        </span>
                      )}
                      {hasVersion ? (
                        <span className="gab-badge gab-badge-gray gab-badge-sm font-mono">
                          {candidate.current_version}
                        </span>
                      ) : null}
                      {!candidate.has_detected_entry ? (
                        <span className="gab-badge gab-badge-amber gab-badge-sm">
                          未识别入口
                        </span>
                      ) : null}
                      {inspectingFolder ? (
                        <span className="text-xs text-status-info">
                          正在重新探测适配器…
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4 text-ink-muted">
                      <span>
                        适配器：
                        <span className="text-ink-secondary">
                          {candidate.adapter_name ||
                            candidate.adapter_id ||
                            "未识别"}
                        </span>
                      </span>
                      {modeLabel ? <span>· {modeLabel}</span> : null}
                      {candidate.has_detected_entry ? (
                        <span>· 已识别可执行入口</span>
                      ) : null}
                    </p>

                    {detectedSummary ? (
                      <p className="mt-1 break-all font-mono text-xs leading-4 text-ink-muted">
                        {detectedSummary}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs leading-4 text-ink-muted">
                        未自动检测到可执行入口，导入后可在脚本卡片中手动指定
                      </p>
                    )}

                    {candidate.already_managed && managedToolCount > 0 ? (
                      <p className="mt-1 break-words text-xs leading-4 text-ink-muted">
                        已有卡片：
                        {candidate.managed_tools
                          .map((tool) => tool.name || tool.id)
                          .join("、")}
                      </p>
                    ) : null}

                    {showFields && draft ? (
                      <div className="mt-3 grid max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <Field label="卡片名称" htmlFor={nameInputId}>
                          <OpticalInput
                            id={nameInputId}
                            type="text"
                            surface="z3"
                            value={draft.name}
                            onChange={(event) =>
                              updateDraft(candidate.folder_name, {
                                name: event.target.value,
                              })
                            }
                            placeholder={
                              candidate.suggested_name || candidate.folder_name
                            }
                            disabled={loading || importing}
                            className="text-xs"
                          />
                        </Field>

                        <Field label="归属游戏">
                          <OpticalSelect
                            options={gameOptions}
                            value={gameValue}
                            surface="z3"
                            onChange={(value) =>
                              updateDraft(candidate.folder_name, {
                                gameId: value,
                              })
                            }
                            ariaLabel={`${candidate.folder_name} 归属游戏`}
                            placeholder="未归类脚本"
                            disabled={loading || importing}
                            size="md"
                            className="w-full"
                            triggerClassName="w-full overflow-hidden"
                          />
                        </Field>

                        <Field
                          label={`适配器${inspectingFolder ? " · 探测中…" : ""}`}
                        >
                          <OpticalSelect
                            options={buildAdapterOptions(adapterValue)}
                            value={adapterValue}
                            surface="z3"
                            onChange={(value) => {
                              if (value === adapterValue) return;
                              void handleAdapterChange(candidate, value);
                            }}
                            ariaLabel={`${candidate.folder_name} 适配器`}
                            placeholder="选择适配器"
                            disabled={adapterDisabled}
                            size="md"
                            className="w-full"
                            triggerClassName="w-full overflow-hidden"
                          />
                        </Field>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </ModalShell>
  );
}

export default ToolDiscoveryModal;
