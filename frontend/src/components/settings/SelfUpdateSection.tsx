import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import {
  applySelfUpdate,
  checkSelfUpdate,
  fetchSelfUpdateStatus,
} from "../../api/client.js";
import type {
  SelfUpdateCheckResponse,
  SelfUpdateStatus,
} from "../../api/types.js";
import { useBackendRestart } from "../../hooks/useBackendRestart.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { configStore, useAppMeta } from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError, openExternalUrl, SectionGroup } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton } from "../ui/index.js";

const ACTIVE_TASK_STATUSES = new Set([
  "checking",
  "pending",
  "queued",
  "downloading",
  "extracting",
  "applying",
  "running",
]);

const POLL_INTERVAL_MS = 1500;

function ReadoutTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-opt-lg bg-surface-1 p-3.5">
      <p className="text-[11px] font-medium text-ink-muted">{label}</p>
      <p className="optical-tabular mt-1 truncate font-mono text-sm text-ink-primary">
        {value}
      </p>
    </div>
  );
}

/**
 * GAB self-update panel: version inspection, release notes, portable/git_source
 * upgrade confirmation, background task polling, and reconnect via `useBackendRestart`.
 */
export function SelfUpdateSection() {
  const appMeta = useAppMeta();
  const confirm = useConfirm();
  const toast = useToast();

  const [status, setStatus] = useState<SelfUpdateStatus | null>(
    appMeta.selfUpdate ?? null
  );
  const [updateCheck, setUpdateCheck] =
    useState<SelfUpdateCheckResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const reconnectTriggeredRef = useRef(false);

  useEffect(() => {
    if (appMeta.selfUpdate) {
      setStatus(appMeta.selfUpdate);
    }
  }, [appMeta.selfUpdate]);

  const { restarting: waitingReconnect, waitForReady } = useBackendRestart({
    initialDelayMs: 1200,
    maxAttempts: 30,
    onReady: async () => {
      await configStore.refreshAll().catch(() => undefined);
      toast.push({
        tone: "success",
        title: "GAB 已更新并重新连接",
        description: "已加载最新版本状态。",
      });
    },
    onTimeout: () => {
      toast.push({
        tone: "warning",
        title: "等待 GAB 重启超时",
        description: "若升级窗口仍在运行，请完成后手动刷新页面。",
      });
    },
  });

  const refreshSelfUpdateStatus = useCallback(async () => {
    try {
      const next = await fetchSelfUpdateStatus();
      if (next && typeof next === "object") {
        setStatus(next);
        return next;
      }
      return null;
    } catch {
      return null;
    }
  }, []);

  const task = status?.task ?? null;
  const taskStatus = task?.status ?? "";
  const taskActive = ACTIVE_TASK_STATUSES.has(taskStatus);
  const rawTaskPercent = Number(task?.percent ?? 0);
  const taskPercent = Number.isFinite(rawTaskPercent)
    ? Math.min(100, Math.max(0, Math.round(rawTaskPercent)))
    : 0;

  useEffect(() => {
    if (!taskActive) return;
    const timer = window.setInterval(() => {
      void refreshSelfUpdateStatus().then((res) => {
        if (res === null && !reconnectTriggeredRef.current) {
          // Backend dropped offline during self-update restart -> poll until recovered.
          reconnectTriggeredRef.current = true;
          void waitForReady();
        }
      });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refreshSelfUpdateStatus, taskActive, waitForReady]);

  useEffect(() => {
    if (
      (taskStatus === "restarting" || taskStatus === "completed") &&
      !reconnectTriggeredRef.current
    ) {
      reconnectTriggeredRef.current = true;
      void waitForReady();
    }
  }, [taskStatus, waitForReady]);

  const currentVersion =
    status?.current_version ||
    updateCheck?.current_version ||
    appMeta.version ||
    "—";
  const latestVersion =
    updateCheck?.latest_version ||
    status?.last_check?.latest_version ||
    "—";
  const rawInstallMode =
    updateCheck?.install_mode ??
    (status?.is_portable
      ? "portable"
      : status?.is_git_source
        ? "git_source"
        : "dev");
  const installMode =
    rawInstallMode === "portable" || rawInstallMode === "git_source"
      ? rawInstallMode
      : "dev";
  const hasUpdate = Boolean(
    updateCheck?.has_update ?? status?.last_check?.has_update
  );
  const canSelfUpdate = Boolean(
    updateCheck?.can_self_update ??
      (status?.is_portable || status?.is_git_source)
  );
  const isPortableInstall =
    updateCheck?.is_portable ??
    status?.is_portable ??
    installMode === "portable";
  const isGitSourceInstall =
    updateCheck?.is_git_source ??
    status?.is_git_source ??
    installMode === "git_source";

  const gitInfoRaw = updateCheck?.git_info;
  const gitInfo =
    gitInfoRaw && typeof gitInfoRaw === "object"
      ? (gitInfoRaw as Record<string, unknown>)
      : {};
  const gitDirty = gitInfo.dirty === true;
  const gitRequirementsChanged = gitInfo.requirements_changed === true;
  const gitDesktopChanged = gitInfo.desktop_changed === true;

  const recommendedAsset = updateCheck?.recommended_asset;
  const recommendedAssetUrl =
    recommendedAsset && typeof recommendedAsset === "object"
      ? typeof (recommendedAsset as Record<string, unknown>).url === "string"
        ? ((recommendedAsset as Record<string, unknown>).url as string).trim()
        : ""
      : "";
  const portableAssetMissing =
    isPortableInstall &&
    ((recommendedAsset !== undefined &&
      recommendedAsset !== null &&
      !recommendedAssetUrl) ||
      recommendedAsset === null);

  const applyBlockReason = !hasUpdate
    ? "当前已是最新版本，无需更新"
    : !canSelfUpdate
      ? "当前运行形态不支持在线自更新"
      : isGitSourceInstall && gitDirty
        ? "检测到 Git 工作区存在未提交修改，更新前请先提交或清理"
        : taskActive
          ? "当前有 GAB 更新任务正在执行，请等待完成"
          : portableAssetMissing
            ? "远端 Release 缺少可用的便携更新包资产，无法自动更新"
            : "";

  const canApplyUpdate =
    hasUpdate &&
    canSelfUpdate &&
    !(isGitSourceInstall && gitDirty) &&
    !portableAssetMissing;

  const targetVersion =
    updateCheck?.latest_version || latestVersion || "最新版本";
  const releaseUrl = updateCheck?.release_url ?? "";
  const releaseNotes =
    updateCheck?.release_notes || status?.last_check?.release_notes || "";
  const updateError =
    updateCheck?.error || status?.last_check?.error || "";

  const handleCheckUpdate = useCallback(async () => {
    if (checking) return;
    setChecking(true);
    try {
      const res = await checkSelfUpdate(true);
      if (!res) {
        toast.push({
          tone: "error",
          title: "检查更新失败",
          description: "更新服务未返回结果",
        });
        return;
      }
      setUpdateCheck(res);
      if (res.error) {
        toast.push({
          tone: "warning",
          title: "检查更新未完成",
          description: res.error,
        });
      } else if (res.has_update) {
        toast.push({
          tone: "success",
          title: "发现新版本",
          description: res.latest_version
            ? `最新版本 ${res.latest_version}`
            : undefined,
        });
      } else {
        toast.push({
          tone: "success",
          title: "当前已是最新版本",
          description: res.latest_version
            ? `最新版本 ${res.latest_version}`
            : undefined,
        });
      }
      await Promise.all([
        refreshSelfUpdateStatus(),
        configStore.refreshAppMeta().catch(() => null),
      ]);
    } catch (error) {
      toast.push({
        tone: "error",
        title: "检查更新失败",
        description: describeError(error, "无法连接 GAB 更新服务"),
      });
    } finally {
      setChecking(false);
    }
  }, [checking, refreshSelfUpdateStatus, toast]);

  const handleApplyUpdate = useCallback(async () => {
    if (!canApplyUpdate || applying || taskActive) {
      if (applyBlockReason) {
        toast.push({
          tone: "warning",
          title: "无法启动 GAB 升级",
          description: applyBlockReason,
        });
      }
      return;
    }

    const details: string[] = [];
    if (isGitSourceInstall) {
      if (gitRequirementsChanged) {
        details.push("检测到 requirements.txt 有变更，重启时将自动同步 Python 依赖。");
      }
      if (gitDesktopChanged) {
        details.push(
          "检测到桌面壳/启动器源码有变更，如需更新原生 exe 请在重启后运行 py scripts/build_desktop.py。"
        );
      }
    }

    const confirmed = await confirm({
      title: isGitSourceInstall
        ? `更新 GAB 源码至 ${targetVersion}`
        : `升级 GAB 至 ${targetVersion}`,
      description: isGitSourceInstall
        ? "拉取远端源码并自动重启。"
        : "后台下载更新包并自动重启。",
      details: details.length > 0 ? details : undefined,
      confirmLabel: isGitSourceInstall ? "拉取并重启" : "下载并升级",
      cancelLabel: "取消",
      tone: "primary",
    });
    if (!confirmed) return;

    setApplying(true);
    reconnectTriggeredRef.current = false;
    try {
      const res = await applySelfUpdate();
      if (!res || res.success === false) {
        toast.push({
          tone: "error",
          title: "启动更新失败",
          description:
            res?.error || res?.message || "无法启动 GAB 自更新流程",
        });
        return;
      }
      toast.push({
        tone: "info",
        title: "已启动 GAB 自更新",
        description:
          res.message ||
          (isGitSourceInstall
            ? "已开始拉取源码更新…"
            : "正在后台下载并校验更新包…"),
      });
      const next = await refreshSelfUpdateStatus();
      if (!next) {
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                task: {
                  status: "downloading",
                  percent: 0,
                  message: res.message || "正在后台下载更新包…",
                },
              }
            : prev
        );
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: "启动更新失败",
        description: describeError(error, "无法启动 GAB 自更新流程"),
      });
    } finally {
      setApplying(false);
    }
  }, [
    applyBlockReason,
    applying,
    canApplyUpdate,
    confirm,
    gitDesktopChanged,
    gitRequirementsChanged,
    isGitSourceInstall,
    refreshSelfUpdateStatus,
    targetVersion,
    taskActive,
    toast,
  ]);

  const handleOpenRelease = useCallback(async () => {
    if (!releaseUrl) return;
    try {
      await openExternalUrl(releaseUrl);
    } catch (error) {
      toast.push({
        tone: "error",
        title: "打开 Release 页面失败",
        description: describeError(error, "无法唤起系统默认浏览器"),
      });
    }
  }, [releaseUrl, toast]);

  const showTaskProgress = Boolean(task && taskStatus && taskStatus !== "idle");

  return (
    <div data-testid="self-update-section">
      <SectionGroup
        index="04"
        title="版本更新"
        divider
        actions={
          <GabBadge size="sm" mono>
            安装形态 {installMode}
          </GabBadge>
        }
        bodyClassName="space-y-3"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <ReadoutTile label="当前版本" value={currentVersion} />
          <ReadoutTile label="最新版本" value={latestVersion} />
          <ReadoutTile
            label="更新状态"
            value={
              waitingReconnect
                ? "正在重启重连…"
                : !status && !updateCheck
                  ? "待检测"
                  : hasUpdate
                    ? "发现新版本"
                    : updateCheck || status?.last_check
                      ? "已是最新"
                      : "待检测"
            }
          />
        </div>

        {updateError ? (
          <p
            className="flex items-start gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-danger"
            role="status"
          >
            <TriangleAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{updateError}</span>
          </p>
        ) : null}

        <OpticalCollapse open={Boolean(releaseNotes)}>
          <div className="pt-1">
            {releaseNotes ? (
              <div className="rounded-opt-lg bg-surface-1 p-3.5">
                <p className="text-xs font-medium text-ink-muted">更新说明</p>
                <pre className="gab-scroll-thin mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-5 text-ink-secondary">
                  {releaseNotes}
                </pre>
              </div>
            ) : null}
          </div>
        </OpticalCollapse>

        <OpticalCollapse open={showTaskProgress}>
          <div className="pt-1">
            {showTaskProgress && task ? (
              <div
                className="rounded-opt-lg bg-surface-1 p-3.5"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-2 text-xs leading-4">
                  <span
                    className={`min-w-0 truncate ${
                      taskStatus === "failed"
                        ? "text-status-danger"
                        : "text-ink-muted"
                    }`.trim()}
                  >
                    {task.message ||
                      (taskStatus === "failed"
                        ? "GAB 更新失败"
                        : `GAB 更新中 · ${taskStatus}`)}
                  </span>
                  <span className="optical-tabular shrink-0 font-mono text-ink-secondary">
                    {taskPercent}%
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ${
                      taskStatus === "failed" ? "bg-status-danger" : "bg-accent-fg"
                    }`.trim()}
                    style={{ width: `${taskPercent}%` }}
                  />
                </div>
                {task.error ? (
                  <p className="mt-1.5 text-xs leading-4 text-status-danger">
                    {task.error}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </OpticalCollapse>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <GabButton
            variant="tonal"
            size="md"
            onClick={() => void handleCheckUpdate()}
            disabled={checking || applying}
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {checking ? "检查中…" : "检查更新"}
          </GabButton>

          <GabButton
            variant="primary"
            size="md"
            onClick={() => void handleApplyUpdate()}
            disabled={!canApplyUpdate || applying || taskActive || waitingReconnect}
          >
            {applying || waitingReconnect ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {waitingReconnect
              ? "重启重连中…"
              : applying
                ? "准备更新…"
                : "立即更新"}
          </GabButton>

          <GabButton
            variant="tonal"
            size="md"
            onClick={() => void handleOpenRelease()}
            disabled={!releaseUrl}
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            前往 Release
          </GabButton>
        </div>

        {hasUpdate && applyBlockReason ? (
          <p
            className="flex items-start gap-1.5 rounded-opt-lg bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-status-warning"
            role="status"
          >
            <TriangleAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{applyBlockReason}</span>
          </p>
        ) : null}
      </SectionGroup>
    </div>
  );
}

export default SelfUpdateSection;
