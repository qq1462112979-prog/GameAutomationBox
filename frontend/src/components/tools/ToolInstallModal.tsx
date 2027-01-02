import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  CloudDownload,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  Square,
  TriangleAlert,
} from "lucide-react";
import {
  openExternalUrl,
  pickDialogPath,
  previewUpstreamToolInstall,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  ToolInstallPreviewResponse,
} from "../../api/types.js";
import { OpticalSelect, type OpticalSelectOption } from "../../optical/react/index.js";
import {
  cancelToolInstallTask,
  configStore,
  isToolInstallActive,
  startToolInstallTask,
  useAdapters,
  useToolInstallState,
} from "../../store/index.js";
import { ModalShell, useToast } from "../overlay/index.js";
import { Field, InlineSwitchField, describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, OpticalInput } from "../ui/index.js";

export interface ToolInstallModalProps {
  open: boolean;
  games: GameEntry[];
  initialAdapterId?: string;
  initialGameId?: string;
  onInstalled?: (gameId: string) => void;
  onClose: () => void;
}

export function ToolInstallModal({
  open,
  games,
  initialAdapterId = "",
  initialGameId = "",
  onInstalled,
  onClose,
}: ToolInstallModalProps) {
  const toast = useToast();
  const baseId = useId();
  const adapters = useAdapters();
  const installState = useToolInstallState();

  const repoAdapters = useMemo<AdapterSummaryItem[]>(
    () =>
      adapters.filter(
        (item) =>
          item.adapter_id !== "generic" &&
          Boolean((item.github_repo ?? "").trim()),
      ),
    [adapters],
  );

  const [selectedAdapterId, setSelectedAdapterId] = useState("");
  const [selectedGameId, setSelectedGameId] = useState("");
  const [toolName, setToolName] = useState("");
  const [installMode, setInstallMode] = useState<"portable" | "custom">("portable");
  const [folderName, setFolderName] = useState("");
  const [customDir, setCustomDir] = useState("");
  const [selectedAssetName, setSelectedAssetName] = useState("");
  const [createDefaultProcess, setCreateDefaultProcess] = useState(true);

  const [preview, setPreview] = useState<ToolInstallPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pickingDir, setPickingDir] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeInstallId, setActiveInstallId] = useState<string | null>(null);

  const activeTask = activeInstallId
    ? installState.tasksById[activeInstallId] ?? null
    : null;
  const isInstalling = Boolean(activeTask && isToolInstallActive(activeTask.status));

  const loadPreview = useCallback(
    async (adapterId: string, forceRefresh = false) => {
      const cleanId = adapterId.trim();
      if (!cleanId) {
        setPreview(null);
        setPreviewError(null);
        return;
      }
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const res = await previewUpstreamToolInstall(cleanId, forceRefresh);
        setPreview(res);
        setToolName((prev) => prev.trim() || res.adapter_name || cleanId);
        setFolderName(res.default_install_folder || cleanId);
        setSelectedAssetName(res.recommended_asset?.name ?? "");
      } catch (err) {
        setPreview(null);
        setPreviewError(describeError(err, "获取上游 Release 预览失败"));
      } finally {
        setPreviewLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    setActiveInstallId(null);
    setSelectedGameId(initialGameId || games[0]?.id || "");
    const targetAid =
      initialAdapterId ||
      repoAdapters[0]?.adapter_id ||
      "";
    setSelectedAdapterId(targetAid);
    setToolName("");
    setInstallMode("portable");
    setCustomDir("");
    setCreateDefaultProcess(true);
    if (targetAid) {
      void loadPreview(targetAid, false);
    } else {
      setPreview(null);
      setPreviewError(null);
    }
  }, [open, initialAdapterId, initialGameId, games, repoAdapters, loadPreview]);

  useEffect(() => {
    if (!activeTask || activeTask.status !== "completed") return;
    void configStore.refreshLocalDiscovery({ force: true });
    onInstalled?.(activeTask.game_id || selectedGameId || "");
  }, [activeTask, onInstalled, selectedGameId]);

  const adapterOptions = useMemo<OpticalSelectOption<string>[]>(
    () =>
      repoAdapters.map((item) => ({
        value: item.adapter_id,
        label: `${item.name || item.adapter_id} (${item.github_repo})`,
      })),
    [repoAdapters],
  );

  const gameOptions = useMemo<OpticalSelectOption<string>[]>(
    () => [
      { value: "", label: "暂不归属游戏（未分类）" },
      ...games.map((g) => ({ value: g.id, label: g.name })),
    ],
    [games],
  );

  const assetOptions = useMemo<OpticalSelectOption<string>[]>(
    () =>
      (preview?.zip_assets ?? []).map((asset) => ({
        value: asset.name,
        label:
          asset.size_mb > 0
            ? `${asset.name} (${asset.size_mb} MB)`
            : asset.name,
      })),
    [preview],
  );

  const handleAdapterChange = (nextAid: string) => {
    setSelectedAdapterId(nextAid);
    setToolName("");
    setActiveInstallId(null);
    void loadPreview(nextAid, false);
  };

  const handleBrowseCustomDir = async () => {
    setPickingDir(true);
    try {
      const res = await pickDialogPath({
        mode: "folder",
        title: "选择第三方工具安装目录（需为空目录或新建子目录）",
      });
      if (res.success && res.path) {
        setCustomDir(res.path);
      }
    } catch (err) {
      toast.push({
        tone: "error",
        title: "打开目录选择器失败",
        description: describeError(err, "无法打开本机目录选择器"),
      });
    } finally {
      setPickingDir(false);
    }
  };

  const handleStartInstall = async () => {
    if (!selectedAdapterId || !preview?.has_supported_zip) return;
    setSubmitting(true);
    try {
      const res = await startToolInstallTask({
        adapter_id: selectedAdapterId,
        game_id: selectedGameId,
        tool_name: toolName.trim() || preview.adapter_name,
        install_mode: installMode,
        folder_name: installMode === "portable" ? folderName.trim() : "",
        custom_dir: installMode === "custom" ? customDir.trim() : "",
        asset_name: selectedAssetName,
        create_default_process: createDefaultProcess,
      });
      if (!res.success || !res.install_id) {
        throw new Error(res.error || "启动安装任务失败");
      }
      setActiveInstallId(res.install_id);
    } catch (err) {
      toast.push({
        tone: "error",
        title: "无法启动安装",
        description: describeError(err, "启动上游安装失败"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelInstall = async () => {
    if (!activeInstallId) return;
    try {
      await cancelToolInstallTask(activeInstallId);
    } catch (err) {
      toast.push({
        tone: "error",
        title: "中止安装失败",
        description: describeError(err, "无法中止安装任务"),
      });
    }
  };

  const handleOpenReleaseUrl = async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="lg"
      title="从上游 Release 安装工具"
      description="根据已加载适配器声明拉取最新 Windows .zip 便携包，自动解压并探测纳管到脚本库。"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="text-[11px] text-ink-muted">
            {preview?.source === "web"
              ? "当前经 GitHub 网页回退通道获取（不占 API 限流配额）"
              : preview?.cached
                ? "已命中本地短时缓存（零额外 API 配额消耗）"
                : "仅原生支持 .zip 便携包，不支持 .7z 自动解压"}
          </div>
          <div className="flex items-center gap-2">
            {isInstalling && activeTask?.cancellable !== false ? (
              <GabButton
                size="md"
                variant="danger"
                onClick={() => void handleCancelInstall()}
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                中止安装
              </GabButton>
            ) : null}
            <GabButton size="md" variant="ghost" onClick={onClose}>
              {activeTask?.status === "completed" ? "完成" : "关闭"}
            </GabButton>
            {!isInstalling && activeTask?.status !== "completed" ? (
              <GabButton
                size="md"
                variant="primary"
                disabled={
                  submitting ||
                  previewLoading ||
                  !selectedAdapterId ||
                  !preview?.has_supported_zip ||
                  (installMode === "custom" && !customDir.trim()) ||
                  (installMode === "portable" && !folderName.trim())
                }
                onClick={() => void handleStartInstall()}
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                确认下载并安装
              </GabButton>
            ) : null}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {repoAdapters.length === 0 ? (
          <div className="rounded-opt-md bg-surface-2 p-4 text-xs leading-6 text-ink-secondary">
            当前本地尚未加载带上游仓库声明（<code className="font-mono">github_repo</code>）的适配器。
            请先前往「设置 → 适配器中心 → 在线目录」加载所需工具的适配器，再回到此处一键安装。
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
              <Field label="选择已加载适配器">
                <OpticalSelect
                  ariaLabel="选择已加载适配器"
                  value={selectedAdapterId}
                  options={adapterOptions}
                  disabled={isInstalling}
                  onChange={handleAdapterChange}
                />
              </Field>
              <div className="flex items-end">
                <GabButton
                  size="md"
                  variant="secondary"
                  disabled={previewLoading || isInstalling || !selectedAdapterId}
                  onClick={() => void loadPreview(selectedAdapterId, true)}
                  title="跳过短时缓存重新获取最新 Release"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${previewLoading ? "animate-spin" : ""}`.trim()}
                    aria-hidden="true"
                  />
                  刷新版本
                </GabButton>
              </div>
            </div>

            {previewLoading ? (
              <div className="flex items-center gap-2 rounded-opt-md bg-surface-2 px-3.5 py-3 text-xs text-ink-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                正在查询上游最新 Release 资产…
              </div>
            ) : previewError ? (
              <div className="rounded-opt-md bg-surface-2 px-3.5 py-3 text-xs text-status-danger">
                {previewError}
              </div>
            ) : preview ? (
              <div className="space-y-3 rounded-opt-md bg-surface-2 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-medium text-ink-primary">
                      {preview.github_repo}
                    </span>
                    <GabBadge size="sm" tone="running" mono>
                      {preview.tag_name || "latest"}
                    </GabBadge>
                    {preview.rate_limit?.limited ? (
                      <GabBadge size="sm" tone="warning">
                        API 限流中 · 网页回退
                      </GabBadge>
                    ) : null}
                  </div>
                  {preview.release_url ? (
                    <GabButton
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleOpenReleaseUrl(preview.release_url)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Release 页面
                    </GabButton>
                  ) : null}
                </div>

                {preview.has_supported_zip ? (
                  <Field label="将下载的 .zip 安装包">
                    <OpticalSelect
                      ariaLabel="将下载的 .zip 安装包"
                      value={selectedAssetName}
                      options={assetOptions}
                      disabled={isInstalling}
                      onChange={setSelectedAssetName}
                    />
                  </Field>
                ) : (
                  <div className="flex items-start gap-2 rounded-opt-sm bg-surface-3 p-3 text-xs leading-5 text-ink-secondary">
                    <TriangleAlert
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <p className="text-ink-primary">
                        {preview.unsupported_reason ||
                          "该仓库最新 Release 未提供可自动安装的 Windows .zip 资产。"}
                      </p>
                      {preview.non_zip_assets.length > 0 ? (
                        <p className="font-mono text-[11px] text-ink-muted">
                          检测到非 .zip 资产：
                          {preview.non_zip_assets.map((a) => a.name).join("、")}
                        </p>
                      ) : null}
                    </div>
                  </div>
                )}

                {preview.install_notes ? (
                  <p className="text-[11px] leading-5 text-ink-muted">
                    安装说明：{preview.install_notes}
                  </p>
                ) : null}
              </div>
            ) : null}

            {preview?.has_supported_zip ? (
              <div className="space-y-3 rounded-opt-md bg-surface-2 p-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="工具显示名称" htmlFor={`${baseId}-tool-name`}>
                    <OpticalInput
                      id={`${baseId}-tool-name`}
                      type="text"
                      surface="z3"
                      value={toolName}
                      disabled={isInstalling}
                      onChange={(e) => setToolName(e.target.value)}
                    />
                  </Field>
                  <Field label="归属游戏">
                    <OpticalSelect
                      ariaLabel="归属游戏"
                      value={selectedGameId}
                      options={gameOptions}
                      disabled={isInstalling}
                      onChange={setSelectedGameId}
                    />
                  </Field>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <GabButton
                    size="sm"
                    variant={installMode === "portable" ? "primary" : "secondary"}
                    disabled={isInstalling}
                    onClick={() => setInstallMode("portable")}
                  >
                    便携目录 (tools/)
                  </GabButton>
                  <GabButton
                    size="sm"
                    variant={installMode === "custom" ? "primary" : "secondary"}
                    disabled={isInstalling}
                    onClick={() => setInstallMode("custom")}
                  >
                    自定义路径
                  </GabButton>
                </div>

                {installMode === "portable" ? (
                  <Field
                    label="便携子目录名（保存为相对路径 tools/<目录名>）"
                    htmlFor={`${baseId}-folder`}
                  >
                    <OpticalInput
                      id={`${baseId}-folder`}
                      type="text"
                      surface="z3"
                      value={folderName}
                      disabled={isInstalling}
                      placeholder={preview.default_install_folder}
                      onChange={(e) => setFolderName(e.target.value)}
                      className="font-mono text-xs"
                    />
                  </Field>
                ) : (
                  <Field
                    label="自定义目标目录（须为新建或空目录）"
                    htmlFor={`${baseId}-custom-dir`}
                  >
                    <div className="flex items-center gap-2">
                      <OpticalInput
                        id={`${baseId}-custom-dir`}
                        type="text"
                        surface="z3"
                        value={customDir}
                        disabled={isInstalling}
                        placeholder="例如：D:\GameTools\MaaFgo"
                        onChange={(e) => setCustomDir(e.target.value)}
                        wrapperClassName="min-w-0 flex-1"
                        className="font-mono text-xs"
                      />
                      <GabButton
                        size="md"
                        variant="secondary"
                        disabled={pickingDir || isInstalling}
                        onClick={() => void handleBrowseCustomDir()}
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        浏览
                      </GabButton>
                    </div>
                  </Field>
                )}

                <InlineSwitchField
                  label="自动创建 1 条默认运行流程"
                  description="安装完成后自动套用适配器默认启动参数与看门狗预设。"
                  checked={createDefaultProcess}
                  disabled={isInstalling}
                  onChange={(checked: boolean) => setCreateDefaultProcess(checked)}
                />
              </div>
            ) : null}

            {activeTask ? (
              <div className="space-y-2 rounded-opt-md bg-surface-2 p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-primary">
                    {activeTask.message || "处理中…"}
                  </span>
                  <span className="font-mono text-[11px] text-ink-muted">
                    {activeTask.status === "completed"
                      ? "100%"
                      : activeTask.status === "failed"
                        ? "失败"
                        : activeTask.status === "cancelled"
                          ? "已取消"
                          : `${activeTask.percent}%`}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full rounded-full bg-accent-fg transition-all duration-200"
                    style={{
                      width: `${
                        activeTask.status === "completed"
                          ? 100
                          : Math.max(4, Math.min(100, activeTask.percent || 0))
                      }%`,
                    }}
                  />
                </div>
                {activeTask.status === "completed" && activeTask.root_dir ? (
                  <p className="font-mono text-[11px] text-ink-muted">
                    已安装至：{activeTask.root_dir}
                  </p>
                ) : null}
                {activeTask.error ? (
                  <p className="text-[11px] text-status-danger">{activeTask.error}</p>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </ModalShell>
  );
}

export default ToolInstallModal;
