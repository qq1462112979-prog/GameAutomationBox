import { useCallback, useEffect, useState } from "react";
import { Plus, Radar, Trash2 } from "lucide-react";
import type { RemoteHandshakeResponse } from "../../api/types.js";
import { classifyEndpointRoute } from "../../mobile/endpointRacer.js";
import type { EndpointRaceAttempt } from "../../mobile/endpointRacer.js";
import { hostStore, useHostStoreState, type HostProfile } from "../../mobile/hostStore.js";
import { useOfflineCache } from "../../mobile/offlineSyncStore.js";
import { DrawerShell, ModalShell, useConfirm } from "../overlay/index.js";
import {
  GabButton,
  GabInlineTag,
  GabStatusText,
  GabSurfaceCard,
} from "../ui/index.js";
import { HostSetupView } from "./HostSetupView.js";

export interface HostSwitcherDrawerProps {
  open: boolean;
  onClose: () => void;
  isOffline?: boolean;
  busy?: boolean;
  probeAttempts?: EndpointRaceAttempt[];
  onSwitchHost?: (serverId: string) => void;
  onReprobe?: () => void;
  onHostConnected?: (
    serverId: string,
    matchedUrl: string,
    handshake: RemoteHandshakeResponse,
  ) => void;
}

export function hostRouteDisplayLabel(url: string): string {
  const route = classifyEndpointRoute(url);
  if (route.kind === "lan") return "LAN";
  if (route.kind === "tailscale") return "Tailscale";
  if (route.kind === "astral") return "Astral";
  return route.label || "自定义远程";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatLastSync(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "尚未同步";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "尚未同步";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function probeReasonLabel(reason: EndpointRaceAttempt["reason"]): string {
  switch (reason) {
    case "timeout":
      return "超时";
    case "http_error":
      return "HTTP 错误";
    case "invalid_response":
      return "无效响应";
    case "server_id_mismatch":
      return "主机指纹不匹配";
    case "network_error":
    default:
      return "网络不可达";
  }
}

interface HostRowProps {
  host: HostProfile;
  active: boolean;
  isOffline: boolean;
  busy: boolean;
  onSwitch: (serverId: string) => void;
  onRemove: (host: HostProfile) => void;
}

function HostRow({
  host,
  active,
  isOffline,
  busy,
  onSwitch,
  onRemove,
}: HostRowProps) {
  const cache = useOfflineCache(host.serverId);
  const routeLabel =
    active && isOffline
      ? "离线"
      : hostRouteDisplayLabel(host.lastActiveUrl || host.candidateUrls[0] || "");
  const lastSync = cache?.lastSyncedAt ?? 0;
  return (
    <GabSurfaceCard
      padding="sm"
      interactive={false}
      active={active}
      data-testid={`host-row-${host.serverId}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink-primary" title={host.serverName || host.serverId}>
            {host.serverName || host.serverId}
          </p>
          <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-muted">
            {host.serverId}
          </p>
        </div>
        <GabStatusText
          tone={active ? (isOffline ? "warning" : "success") : "neutral"}
          dot
          className="shrink-0"
        >
          {active ? "当前主机" : "已保存"}
        </GabStatusText>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-ink-muted">
        <GabInlineTag tone={active && isOffline ? "warning" : "info"}>
          {routeLabel}
        </GabInlineTag>
        <span className="optical-tabular">{host.candidateUrls.length} 个候选地址</span>
        <span className="optical-tabular">上次同步 {formatLastSync(lastSync)}</span>
      </div>

      {host.lastActiveUrl ? (
        <p className="mt-1.5 truncate font-mono text-[10px] text-ink-secondary" title={host.lastActiveUrl}>
          {host.lastActiveUrl}
        </p>
      ) : null}

      <div className="mt-2.5 flex items-center gap-1.5">
        {!active ? (
          <GabButton
            variant="tonal"
            size="sm"
            disabled={busy}
            onClick={() => onSwitch(host.serverId)}
          >
            切换主机
          </GabButton>
        ) : null}
        <GabButton
          variant="ghost"
          size="sm"
          disabled={busy}
          className="text-status-danger"
          onClick={() => onRemove(host)}
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          移除主机
        </GabButton>
      </div>
    </GabSurfaceCard>
  );
}

export function HostSwitcherDrawer({
  open,
  onClose,
  isOffline = false,
  busy = false,
  probeAttempts = [],
  onSwitchHost,
  onReprobe,
  onHostConnected,
}: HostSwitcherDrawerProps) {
  const hostState = useHostStoreState();
  const confirm = useConfirm();
  const [addOpen, setAddOpen] = useState(false);

  const activeHost =
    hostState.hosts.find((host) => host.serverId === hostState.activeServerId) ?? null;

  useEffect(() => {
    if (!open) setAddOpen(false);
  }, [open]);

  const handleSwitch = useCallback(
    (serverId: string) => {
      if (busy) return;
      if (onSwitchHost) {
        onSwitchHost(serverId);
        return;
      }
      void hostStore.setActiveHost(serverId).catch(() => undefined);
    },
    [busy, onSwitchHost],
  );

  const handleRemove = useCallback(
    async (host: HostProfile) => {
      const name = host.serverName || host.serverId;
      const ok = await confirm({
        title: "移除主机",
        description: `确定移除已保存的主机「${name}」吗？该主机的本机令牌与配置将被清除。`,
        confirmLabel: "移除主机",
        tone: "danger",
      });
      if (!ok) return;
      await hostStore.removeHost(host.serverId);
    },
    [confirm],
  );

  const activeRouteLabel = activeHost
    ? isOffline
      ? "离线"
      : hostRouteDisplayLabel(activeHost.lastActiveUrl || activeHost.candidateUrls[0] || "")
    : "";

  return (
    <>
      <DrawerShell
        open={open}
        onClose={onClose}
        title="主机与线路"
        eyebrow="多主机接入"
        description={
          activeHost
            ? `当前：${activeHost.serverName || activeHost.serverId} · ${activeRouteLabel || "未探测"}`
            : "尚未选择主机"
        }
        busy={busy}
        panelTestId="host-switcher-drawer"
        footer={
          <GabButton
            variant="primary"
            size="md"
            className="w-full"
            disabled={busy}
            onClick={() => setAddOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加新主机
          </GabButton>
        }
      >
        <div className="flex flex-col gap-3">
          {activeHost ? (
            <GabSurfaceCard
              padding="sm"
              interactive={false}
              data-testid="host-switcher-diagnostics"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Radar className="h-3.5 w-3.5 text-accent-fg" aria-hidden="true" />
                  <p className="gab-eyebrow">当前线路探测</p>
                </div>
                {onReprobe ? (
                  <GabButton
                    variant="tonal"
                    size="sm"
                    disabled={busy}
                    onClick={onReprobe}
                  >
                    重新探测最优线路
                  </GabButton>
                ) : null}
              </div>

              {probeAttempts.length === 0 ? (
                <p className="mt-2 text-[11px] leading-5 text-ink-muted">
                  暂无探测记录，点击「重新探测最优线路」查看各候选地址延迟与失败原因。
                </p>
              ) : (
                <div className="mt-2 flex flex-col gap-2">
                  {probeAttempts.map((attempt, index) => (
                    <div
                      key={`${attempt.url}-${index}`}
                      data-testid={`host-probe-attempt-${index}`}
                    >
                      <div className="flex items-center gap-2">
                        <GabInlineTag
                          tone={attempt.ok ? "success" : "neutral"}
                          className="w-16 shrink-0"
                        >
                          {hostRouteDisplayLabel(attempt.url)}
                        </GabInlineTag>
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-secondary"
                          title={attempt.url}
                        >
                          {attempt.url}
                        </span>
                        <GabStatusText
                          tone={attempt.ok ? "success" : "danger"}
                          title={attempt.error}
                          className="shrink-0"
                        >
                          {attempt.ok
                            ? `在线${typeof attempt.latencyMs === "number" ? ` · ${attempt.latencyMs}ms` : ""}`
                            : `${probeReasonLabel(attempt.reason)}${typeof attempt.latencyMs === "number" ? ` · ${attempt.latencyMs}ms` : ""}`}
                        </GabStatusText>
                      </div>
                      {!attempt.ok && attempt.error ? (
                        <p className="mt-0.5 pl-[72px] text-[10px] leading-4 text-ink-muted">
                          {attempt.error}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </GabSurfaceCard>
          ) : null}

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <h3 className="gab-eyebrow">已保存主机</h3>
              <span className="optical-tabular font-mono text-[10px] text-ink-muted">
                {hostState.hosts.length} 台
              </span>
            </div>
            {hostState.hosts.length === 0 ? (
              <GabSurfaceCard padding="sm" interactive={false}>
                <p className="py-3 text-center text-xs text-ink-muted">
                  暂无已保存主机，点击下方「添加新主机」开始配对。
                </p>
              </GabSurfaceCard>
            ) : (
              hostState.hosts.map((host) => (
                <HostRow
                  key={host.serverId}
                  host={host}
                  active={host.serverId === hostState.activeServerId}
                  isOffline={isOffline}
                  busy={busy}
                  onSwitch={handleSwitch}
                  onRemove={(target) => void handleRemove(target)}
                />
              ))
            )}
          </div>
        </div>
      </DrawerShell>

      <ModalShell
        open={addOpen}
        onClose={() => {
          if (!busy) setAddOpen(false);
        }}
        title="添加新主机"
        description="扫码或手动输入配对信息，保存后可随时在主机列表切换。"
        size="md"
        variant="frosted"
        role="dialog"
        ariaLabel="添加新主机"
        busy={busy}
        panelTestId="add-host-modal"
        bodyClassName="p-4"
      >
        <HostSetupView
          showHeading={false}
          className="max-w-none"
          onCancel={() => setAddOpen(false)}
          onConnected={(serverId, matchedUrl, handshake) => {
            setAddOpen(false);
            if (onHostConnected) {
              onHostConnected(serverId, matchedUrl, handshake);
            } else {
              void hostStore.setActiveHost(serverId).catch(() => undefined);
            }
          }}
        />
      </ModalShell>
    </>
  );
}

export default HostSwitcherDrawer;
