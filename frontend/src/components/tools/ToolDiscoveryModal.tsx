import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { FolderOpen, RefreshCw, X } from "lucide-react";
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
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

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

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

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
  if (candidate.gui_exec_path && candidate.gui_exec_path !== candidate.cli_exec_path) {
    parts.push(`GUI: ${candidate.gui_exec_path}`);
  }
  if (candidate.web_ui_url) parts.push(`Web: ${candidate.web_ui_url}`);
  return parts.join(" · ");
}

/**
 * Local `tools/` directory discovery and batch import modal.
 * Rendered as a body portal sibling pair: frosted Z3.5 backdrop +
 * `.optical-dialog-layer` wrapping a borderless Z2 `bg-surface-2` surface.
 */
export function ToolDiscoveryModal({
  open,
  games,
  onImported,
  onClose,
}: ToolDiscoveryModalProps) {
  const titleId = useId();
  const descId = useId();
  const baseId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const scanRequestRef = useRef(0);
  const adapterInspectSeqRef = useRef<Record<string, number>>({});

  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const toast = useGabToast();
  const { refreshState } = useGabStore();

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

      if (adaptersResult.status === "fulfilled" && adaptersResult.value.success !== false) {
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

  // Reset session state and load scan + adapters in parallel whenever opened.
  useEffect(() => {
    if (!open) return;
    setShowManaged(false);
    setCandidates([]);
    setDrafts({});
    setAdapters([]);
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
  }, [open, runScan]);

  // Lock the optical viewport while the modal is visible.
  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  // Escape closes the dialog unless an import is in flight.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (importing) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, importing, onClose]);

  // Move initial focus into the dialog.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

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
          toast({
            type: "warning",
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
          const previousSuggested = candidate.suggested_name || candidate.folder_name;
          const nextSuggested = refreshed.suggested_name || refreshed.folder_name;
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
        toast({
          type: "error",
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
        toast({
          type: "error",
          title: "打开 tools 目录失败",
          description: res.error || res.message || "未知错误",
        });
        return;
      }
      if (res.tools_dir) setToolsDir(res.tools_dir);
      toast({
        type: "success",
        title: "已打开本地 tools/ 目录",
        description: res.tools_dir || toolsDir || "tools/",
      });
    } catch (error) {
      toast({
        type: "error",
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

  const adapterBaseOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: AUTO_ADAPTER_VALUE, label: AUTO_ADAPTER_LABEL },
    ];
    for (const adapter of adapters) {
      const id = (adapter.adapter_id || "").trim();
      if (!id) continue;
      const name = (adapter.name || "").trim();
      options.push({
        value: id,
        label: name && name !== id ? `${name} (${id})` : name || id,
      });
    }
    return options;
  }, [adapters]);

  const buildAdapterOptions = useCallback(
    (currentAdapterId: string): readonly OpticalSelectOption[] => {
      const trimmed = currentAdapterId.trim();
      if (!trimmed || adapterBaseOptions.some((option) => option.value === trimmed)) {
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
    () => candidates.reduce((count, item) => count + (item.already_managed ? 0 : 1), 0),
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
      if (draft.adapterId) item.adapter_id = draft.adapterId;
      items.push(item);
    }
    if (items.length === 0) {
      toast({ type: "warning", title: "请至少勾选一个脚本目录" });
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
        toast({
          type: "error",
          title: "批量导入失败",
          description: firstError,
        });
        return;
      }

      await refreshState();
      const firstImported = imported[0];
      const firstGameId = firstImported?.game_id || undefined;

      if (errors.length > 0) {
        const errorSummary = errors
          .slice(0, 3)
          .map((item) => `${item.folder_name || "未知目录"}：${item.error || "导入失败"}`)
          .join("；");
        const suffix = errors.length > 3 ? " 等" : "";
        toast({
          type: "warning",
          title: `已导入 ${importedCount} 个脚本，${errors.length} 项失败`,
          description: `${errorSummary}${suffix}`,
        });
      } else {
        toast({
          type: "success",
          title: `已成功导入 ${importedCount} 个本地脚本`,
          description: "已保存为便携相对路径并纳入脚本库",
        });
      }

      onImported?.(firstGameId);
      onClose();
    } catch (error) {
      toast({
        type: "error",
        title: "批量导入失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setImporting(false);
    }
  }, [candidates, drafts, importing, onClose, onImported, refreshState, toast]);

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleBackdropClick = () => {
    if (importing) return;
    onClose();
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="optical-dialog gab-modal-enter flex max-h-[88vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl bg-surface-2 shadow-2xl outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-busy={loading || importing || undefined}
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider bg-surface-2 px-5 py-4">
            <div className="min-w-0">
              <p className="gab-eyebrow">LOCAL TOOLS DISCOVERY · 本地脚本发现</p>
              <h2 id={titleId} className="mt-1 text-base font-medium text-ink-primary">
                发现本地 tools/ 目录脚本
              </h2>
              <p id={descId} className="mt-1 text-xs leading-5 text-ink-muted">
                扫描本地 tools/ 子目录并批量纳管为脚本卡片，导入后一律以便携相对路径保存。
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={importing}
              aria-label="关闭弹窗"
              title="关闭"
              className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="gab-scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
            <div className="rounded-xl bg-surface-1 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-medium text-ink-muted">扫描目录</p>
                  <p
                    className="mt-1 break-all font-mono text-xs text-ink-primary"
                    title={toolsDir || "tools/"}
                  >
                    {toolsDir || "tools/"}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleOpenDir()}
                    disabled={openingDir || importing}
                    className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    打开 tools 目录
                  </button>
                  <button
                    type="button"
                    onClick={() => void runScan()}
                    disabled={loading || importing}
                    className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                    {loading ? "扫描中…" : "重新扫描"}
                  </button>
                </div>
              </div>
              <p className="mt-2 text-[11px] leading-4 text-ink-muted">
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

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-1 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-primary">显示已纳管目录</p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                  关闭时仅显示待纳入目录；开启后可为已纳管目录派生额外流程卡片
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={showManaged}
                aria-label="显示已纳管目录"
                onClick={() => setShowManaged((value) => !value)}
                className="optical-switch shrink-0"
              />
            </div>

            {scanError ? (
              <div
                className="rounded-xl bg-surface-1 px-3.5 py-2.5 text-[11px] leading-5 text-status-danger"
                role="alert"
              >
                扫描失败：{scanError}
              </div>
            ) : null}

            {loading && candidates.length === 0 ? (
              <div className="rounded-xl bg-surface-1 px-4 py-10 text-center">
                <p className="text-xs font-medium text-ink-primary">
                  正在扫描 tools/ 目录并探测适配器…
                </p>
                <p className="mt-1.5 text-[11px] text-ink-muted">
                  请稍候，扫描完成后将列出可纳管的脚本子目录
                </p>
              </div>
            ) : scanError && candidates.length === 0 ? (
              <div className="rounded-xl bg-surface-1 px-4 py-8 text-center">
                <p className="text-xs font-medium text-status-danger">
                  扫描 tools/ 目录失败
                </p>
                <p className="mt-1.5 break-all text-[11px] leading-4 text-ink-muted">
                  {scanError}
                </p>
                <button
                  type="button"
                  onClick={() => void runScan()}
                  className="optical-btn-tonal mt-3 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
                >
                  重试扫描
                </button>
              </div>
            ) : visibleCandidates.length === 0 ? (
              <div className="rounded-xl bg-surface-1 px-4 py-8 text-center">
                <p className="text-xs font-medium text-ink-primary">
                  {candidates.length > 0
                    ? "所有本地脚本目录均已纳入管理"
                    : "tools/ 目录下暂无可纳管的脚本子目录"}
                </p>
                <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">
                  {candidates.length > 0
                    ? "如需为已纳管目录派生多张流程卡片，可开启上方「显示已纳管目录」后勾选导入。"
                    : "请将第三方脚本项目作为独立文件夹放入 tools/ 目录（例如 tools/MaaFgo/），再点击「重新扫描」。"}
                </p>
                {candidates.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => void handleOpenDir()}
                    disabled={openingDir}
                    className="optical-btn-tonal mt-3 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    打开 tools 目录
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2.5">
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
                  const showFields = Boolean(draft) && (selected || !candidate.already_managed);
                  const nameInputId = `${baseId}-name-${index}`;
                  const gameValue = draft?.gameId ?? "";
                  const adapterValue = draft?.adapterId ?? "";
                  const adapterDisabled =
                    loading || importing || inspectingFolder;

                  return (
                    <div
                      key={candidate.folder_name}
                      className="rounded-xl bg-surface-1 p-3.5"
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) =>
                            updateDraft(candidate.folder_name, {
                              selected: event.target.checked,
                            })
                          }
                          disabled={!draft || loading || importing}
                          aria-label={`选择导入目录 ${candidate.folder_name}`}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent-fg disabled:cursor-not-allowed disabled:opacity-50"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="min-w-0 break-all font-mono text-xs font-medium text-ink-primary">
                              {candidate.folder_name}
                            </span>
                            {candidate.already_managed ? (
                              <span className="inline-flex items-center rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                                已纳管{managedToolCount > 0 ? ` · ${managedToolCount} 卡` : ""}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-accent-bg px-2 py-0.5 text-[10px] font-medium text-ink-primary">
                                待纳入
                              </span>
                            )}
                            {hasVersion ? (
                              <span className="inline-flex items-center rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                                {candidate.current_version}
                              </span>
                            ) : null}
                            {!candidate.has_detected_entry ? (
                              <span className="inline-flex items-center rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-status-warning">
                                未识别入口
                              </span>
                            ) : null}
                            {inspectingFolder ? (
                              <span className="text-[10px] text-status-info">
                                正在重新探测适配器…
                              </span>
                            ) : null}
                          </div>

                          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ink-muted">
                            <span>
                              适配器：
                              <span className="text-ink-secondary">
                                {candidate.adapter_name || candidate.adapter_id || "未识别"}
                              </span>
                            </span>
                            {modeLabel ? <span>· {modeLabel}</span> : null}
                            {candidate.has_detected_entry ? (
                              <span>· 已识别可执行入口</span>
                            ) : null}
                          </p>

                          {detectedSummary ? (
                            <p className="mt-1 break-all font-mono text-[11px] leading-4 text-ink-subtle">
                              {detectedSummary}
                            </p>
                          ) : (
                            <p className="mt-1 text-[11px] leading-4 text-ink-subtle">
                              未自动检测到可执行入口，导入后可在脚本卡片中手动指定
                            </p>
                          )}

                          {candidate.already_managed && managedToolCount > 0 ? (
                            <p className="mt-1 break-words text-[11px] leading-4 text-ink-subtle">
                              已有卡片：
                              {candidate.managed_tools
                                .map((tool) => tool.name || tool.id)
                                .join("、")}
                            </p>
                          ) : null}

                          {showFields && draft ? (
                            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                              <div className="min-w-0">
                                <label
                                  htmlFor={nameInputId}
                                  className="block text-[11px] font-medium text-ink-muted"
                                >
                                  卡片名称
                                </label>
                                <div className="optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                                  <input
                                    id={nameInputId}
                                    type="text"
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
                                    className="h-7 w-full bg-transparent px-3 text-xs text-ink-primary outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
                                  />
                                </div>
                              </div>

                              <div className="min-w-0">
                                <span className="block text-[11px] font-medium text-ink-muted">
                                  归属游戏
                                </span>
                                <OpticalSelect
                                  options={gameOptions}
                                  value={gameValue}
                                  onChange={(value) =>
                                    updateDraft(candidate.folder_name, { gameId: value })
                                  }
                                  ariaLabel={`${candidate.folder_name} 归属游戏`}
                                  placeholder="未归类脚本"
                                  disabled={loading || importing}
                                  size="md"
                                  className="mt-1.5 w-full"
                                  triggerClassName="w-full overflow-hidden"
                                />
                              </div>

                              <div className="min-w-0">
                                <span className="block text-[11px] font-medium text-ink-muted">
                                  适配器{inspectingFolder ? " · 探测中…" : ""}
                                </span>
                                <OpticalSelect
                                  options={buildAdapterOptions(adapterValue)}
                                  value={adapterValue}
                                  onChange={(value) => {
                                    if (value === adapterValue) return;
                                    void handleAdapterChange(candidate, value);
                                  }}
                                  ariaLabel={`${candidate.folder_name} 适配器`}
                                  placeholder="选择适配器"
                                  disabled={adapterDisabled}
                                  size="md"
                                  className="mt-1.5 w-full"
                                  triggerClassName="w-full overflow-hidden"
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-divider bg-surface-2 px-5 py-3.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs text-ink-secondary">
                已选
                <span className="optical-tabular inline-block min-w-[2ch] text-center font-mono text-xs font-medium text-ink-primary">
                  {selectedCount}
                </span>
                项
              </span>
              <button
                type="button"
                onClick={handleSelectAllUnmanaged}
                disabled={loading || importing || unmanagedCount === 0}
                className="optical-btn-ghost inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                全选未纳管
              </button>
              <button
                type="button"
                onClick={handleClearSelection}
                disabled={importing || selectedCount === 0}
                className="optical-btn-ghost inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                清空选择
              </button>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={importing}
                className="optical-btn-tonal inline-flex h-8 w-[72px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => void handleImport()}
                disabled={loading || importing || selectedCount === 0}
                className="optical-btn-primary inline-flex h-8 w-[140px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                {importing ? "正在导入…" : `批量导入 (${selectedCount})`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ToolDiscoveryModal;
