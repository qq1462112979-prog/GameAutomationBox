import { useCallback, useState } from "react";
import { Loader2, Power, RefreshCw } from "lucide-react";
import { exitApp } from "../../api/client.js";
import type { TrayStatus } from "../../api/types.js";
import { useBackendRestart } from "../../hooks/useBackendRestart.js";
import { exitGabCompletelyFromUI, isTauriShell } from "../../lib/tauri.js";
import {
  configStore,
  remoteInfoStore,
  useAppMeta,
  useConfigSelector,
  useRemoteInfoState,
  useRuntimeSelector,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError, SectionGroup } from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabReadoutCard,
  GabStatusText,
  GabSurfaceCard,
} from "../ui/index.js";

export interface BackendControlSectionProps {
  trayStatus: TrayStatus | null;
  onRefreshTrayStatus: () => Promise<void>;
}

/**
 * Displays read-only backend runtime telemetry (PID, listen address, privileges,
 * host shell, workdir) and smooth restart / clean exit controls.
 * Port & LAN/VPN configuration lives exclusively in the Remote Access tab.
 */
export function BackendControlSection({
  trayStatus,
  onRefreshTrayStatus,
}: BackendControlSectionProps) {
  const appMeta = useAppMeta();
  const remoteConfig = useConfigSelector((s) => s.remoteConfig);
  const { info: remoteInfo } = useRemoteInfoState();
  const toolStates = useRuntimeSelector((s) => s.toolStates);
  const runningTaskCount = Object.values(toolStates).filter(
    (item) => item && item.run_kind !== "service",
  ).length;
  const queueRunning = useRuntimeSelector((s) => Boolean(s.queueState.running));
  const confirm = useConfirm();
  const toast = useToast();

  const [exiting, setExiting] = useState(false);

  const hasActiveTasks = runningTaskCount > 0 || queueRunning;

  const instanceInfo = appMeta.instanceInfo;
  const runtimeHost =
    remoteInfo?.runtime_listen_host ??
    instanceInfo?.runtime_listen_host ??
    (remoteConfig.enabled ? "0.0.0.0" : "127.0.0.1");
  const runtimePort =
    remoteInfo?.runtime_port ??
    instanceInfo?.runtime_port ??
    (typeof window !== "undefined" && window.location.port
      ? Number(window.location.port)
      : 8765);
  const configuredPort =
    remoteInfo?.configured_port ??
    instanceInfo?.configured_port ??
    runtimePort;
  const portPendingRestart = configuredPort !== runtimePort;

  const { restarting, attempt, restart } = useBackendRestart({
    onReady: async (ctx) => {
      if (ctx?.redirectedUrl) {
        toast.push({
          tone: "success",
          title: "新端口服务已就绪",
          description: `正在自动跳转至端口 ${ctx.targetPort}…`,
        });
        return;
      }
      await Promise.all([
        configStore.refreshAll().catch(() => undefined),
        onRefreshTrayStatus().catch(() => undefined),
        remoteInfoStore.refresh({ force: true, silent: true }).catch(() => undefined),
      ]);
      toast.push({
        tone: "success",
        title: "后台服务已重启并重新连接",
        description: "配置与远程访问监听已重新加载。",
      });
    },
    onTimeout: () => {
      toast.push({
        tone: "warning",
        title: "等待后端恢复超时",
        description: "请稍后手动刷新页面确认服务状态。",
      });
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "平滑重启 GAB 后端失败",
        description: describeError(err, "无法重启 GAB 后台服务"),
      });
    },
  });

  const handleRestartBackend = useCallback(async () => {
    if (restarting) return;
    const confirmed = await confirm({
      title: hasActiveTasks ? "重启后台服务提醒" : "平滑重启 GAB 后端？",
      description: hasActiveTasks
        ? "当前有自动化任务或队列正在运行，重启后台服务可能导致正在执行的监控中断。确认继续吗？"
        : portPendingRestart
          ? `将平滑重启 GAB 后台服务并切换至新端口 ${configuredPort}，页面将在就绪后自动跳转。`
          : "将平滑重启 GAB 后台服务与远程访问监听，期间连接会短暂中断并在约 1~2 秒后自动恢复。",
      details: [
        `当前监听：${runtimeHost}:${runtimePort}`,
        ...(portPendingRestart ? [`目标端口：${configuredPort}`] : []),
        "已保存的配置、脚本卡片与运行历史不会丢失",
      ],
      confirmLabel: hasActiveTasks ? "仍要重启" : "平滑重启",
      cancelLabel: "取消",
      tone: hasActiveTasks ? "danger" : "primary",
    });
    if (!confirmed) return;

    toast.push({
      tone: "info",
      title: "正在平滑重启 GAB 后端",
      description: portPendingRestart
        ? `等待新端口 ${configuredPort} 就绪并自动跳转…`
        : "服务将在 1~2 秒内自动恢复连接…",
    });
    await restart();
  }, [
    configuredPort,
    confirm,
    hasActiveTasks,
    portPendingRestart,
    restart,
    restarting,
    runtimeHost,
    runtimePort,
    toast,
  ]);

  const handleExit = useCallback(async () => {
    if (exiting) return;
    const confirmed = await confirm({
      title: "彻底退出 GAB？",
      description:
        "将立即停止正在运行的自动化任务并彻底退出 GAB 后台服务与桌面窗口。",
      details: [
        "后台任务与队列会被强制终止",
        "系统托盘图标将一并移除",
        "下次启动需要重新打开 GAB",
      ],
      confirmLabel: "彻底退出",
      cancelLabel: "取消",
      tone: "danger",
    });
    if (!confirmed) return;

    setExiting(true);
    try {
      if (isTauriShell()) {
        const ok = await exitGabCompletelyFromUI({
          runningTools: toolStates,
          queueRunning,
          hasActiveTasks,
          onPrompt: () => "confirm",
        });
        if (!ok) return;
      } else {
        const res = await exitApp(true);
        if (res && res.success === false) {
          toast.push({
            tone: "error",
            title: "彻底退出 GAB 失败",
            description: res.error || res.message || "后端拒绝退出请求",
          });
          return;
        }
      }
      toast.push({
        tone: "info",
        title: "正在彻底退出 GAB",
        description: "后台服务即将停止，请稍候。",
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "退出 GAB 失败",
        description: describeError(err, "无法通知后台服务退出"),
      });
    } finally {
      setExiting(false);
    }
  }, [confirm, exiting, hasActiveTasks, queueRunning, toast, toolStates]);

  const trayActive = Boolean(trayStatus?.active);

  return (
    <div data-testid="backend-control-section">
      <SectionGroup
        indexed
        title="后台服务控制"
        divider
        actions={
          <GabStatusText tone={trayActive ? "success" : "neutral"}>
            {trayActive ? "后台常驻中" : "仅前端模式"}
          </GabStatusText>
        }
        bodyClassName="space-y-3"
      >
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <GabReadoutCard
            compact
            label="服务 PID"
            value={appMeta.pid !== null ? String(appMeta.pid) : "—"}
          />
          <GabReadoutCard
            compact
            label="监听端口"
            value={`${runtimeHost}:${runtimePort}`}
            subtext={
              portPendingRestart ? (
                <span className="text-status-warning">
                  {`待生效 :${configuredPort}`}
                </span>
              ) : undefined
            }
          />
          <GabReadoutCard
            compact
            label="运行权限"
            value={appMeta.isAdmin ? "管理员权限" : "标准用户权限"}
          />
          <GabReadoutCard
            compact
            label="宿主环境"
            value={isTauriShell() ? "Tauri 桌面壳" : "浏览器控制台"}
          />
        </div>

        {appMeta.baseDir ? (
          <GabSurfaceCard
            interactive={false}
            padding="sm"
            className="px-3.5 text-xs text-ink-muted"
          >
            工作目录：
            <span className="ml-1 break-all font-mono text-ink-secondary">
              {appMeta.baseDir}
            </span>
          </GabSurfaceCard>
        ) : null}

        <GabSurfaceCard
          interactive={false}
          padding="md"
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <p className="min-w-0 text-xs leading-5 text-ink-secondary">
            {hasActiveTasks
              ? `当前有 ${runningTaskCount + (queueRunning ? 1 : 0)} 项后台任务活动，重启或退出前会二次确认`
              : "当前没有运行中的自动化任务，重启或退出仅作用于后台服务与托盘进程"}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <GabButton
              variant="tonal"
              size="md"
              onClick={() => void handleRestartBackend()}
              disabled={restarting}
            >
              {restarting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {restarting
                ? attempt > 0
                  ? `重连中 (${attempt})…`
                  : "正在重启…"
                : "平滑重启 GAB 后端"}
            </GabButton>
            <GabButton
              variant="danger"
              size="md"
              onClick={() => void handleExit()}
              disabled={exiting}
            >
              {exiting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Power className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              彻底退出 GAB
            </GabButton>
          </div>
        </GabSurfaceCard>
      </SectionGroup>
    </div>
  );
}

export default BackendControlSection;
