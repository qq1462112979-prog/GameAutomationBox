import { useMemo } from "react";
import {
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  Smartphone,
  TriangleAlert,
} from "lucide-react";
import type {
  RemoteEndpointItem,
  RemoteInfoResponse,
} from "../../../api/types.js";
import {
  InlineSwitchField,
  SectionGroup,
  openExternalUrl,
} from "../../ui/FormPrimitives.js";
import {
  GabButton,
  GabInlineTag,
  GabReadoutCard,
  GabStatusText,
  GabSurfaceCard,
} from "../../ui/index.js";
import {
  buildLocalPreviewMobileUrl,
  describeEndpointKind,
  formatEndpointDisplayName,
} from "./remoteHelpers.js";

export interface RemoteConnectAndPairingSectionProps {
  info: RemoteInfoResponse | null;
  isLocal: boolean;
  /** True only during initial cold fetch before any snapshot exists. */
  initialLoading: boolean;
  /** True whenever a background or forced refresh is in flight (spins icon only). */
  refreshing: boolean;
  restarting: boolean;
  restartAttempt: number;
  loggingOut: boolean;
  withPairingCode: boolean;
  endpoints: RemoteEndpointItem[];
  preferredBaseUrl: string;
  onRefresh: () => void;
  onRestart: () => void;
  onLogout: () => void;
  onToggleWithPairingCode: (next: boolean) => void;
  onOpenPairingQr: (baseUrl?: string, mode?: "pwa" | "app") => void;
  onCopyText: (text: string, label: string) => void;
}

/**
 * Top-level Section 01 combining live runtime status, one-time pairing option,
 * and unified access list (aggregated Android multi-endpoint row + per-node PWA rows).
 */
export function RemoteConnectAndPairingSection({
  info,
  isLocal,
  initialLoading,
  refreshing,
  restarting,
  restartAttempt,
  loggingOut,
  withPairingCode,
  endpoints,
  preferredBaseUrl,
  onRefresh,
  onRestart,
  onLogout,
  onToggleWithPairingCode,
  onOpenPairingQr,
  onCopyText,
}: RemoteConnectAndPairingSectionProps) {
  const runtimeHost = info?.runtime_listen_host || "127.0.0.1";
  const runtimePort = info?.runtime_port ?? info?.configured_port ?? 8765;
  const configuredHost =
    info?.configured_listen_host || (info?.enabled ? "0.0.0.0" : "127.0.0.1");
  const configuredPort = info?.configured_port ?? runtimePort;
  const firewallAllowed = info?.firewall?.allowed === true;
  const staleRulesCount = info?.firewall?.stale_rules?.length ?? 0;

  const shareableEndpoints = useMemo(
    () => endpoints.filter((ep) => ep.kind !== "local"),
    [endpoints],
  );
  const localEndpoint = useMemo(
    () => endpoints.find((ep) => ep.kind === "local") ?? null,
    [endpoints],
  );
  const primaryEndpoint = useMemo(
    () =>
      endpoints.find((ep) => ep.base_url === preferredBaseUrl) ??
      shareableEndpoints[0] ??
      localEndpoint ??
      null,
    [endpoints, localEndpoint, preferredBaseUrl, shareableEndpoints],
  );

  const localPreviewUrl = useMemo(
    () => buildLocalPreviewMobileUrl(runtimePort),
    [runtimePort],
  );

  const allCandidateUrlsText = useMemo(
    () => shareableEndpoints.map((ep) => ep.base_url).join("\n"),
    [shareableEndpoints],
  );

  return (
    <SectionGroup
      indexed
      title="远程连接与扫码配对"
      actions={
        <div className="flex flex-wrap items-center gap-3">
          {info ? (
            <GabStatusText
              tone={info.remote_listening ? "success" : "neutral"}
            >
              {info.remote_listening ? "已对外可达" : "仅本机监听"}
            </GabStatusText>
          ) : null}
          <GabButton
            variant="tonal"
            size="sm"
            onClick={onRefresh}
            disabled={refreshing}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
            刷新状态
          </GabButton>
        </div>
      }
      bodyClassName="space-y-4"
    >
      {/* 运行时状态概览 */}
      {!info && initialLoading ? (
        <div
          className="grid grid-cols-1 gap-3 sm:grid-cols-3"
          aria-label="正在读取远程访问状态"
        >
          <div className="optical-shimmer h-[76px] rounded-opt-lg bg-surface-1" />
          <div className="optical-shimmer h-[76px] rounded-opt-lg bg-surface-1" />
          <div className="optical-shimmer h-[76px] rounded-opt-lg bg-surface-1" />
        </div>
      ) : info ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <GabReadoutCard
              label="监听地址"
              value={`${runtimeHost}:${runtimePort}`}
              subtext={
                info.needs_restart ? (
                  <span className="text-status-warning">
                    {`待生效 ${configuredHost}:${configuredPort}`}
                  </span>
                ) : undefined
              }
            />

            <GabReadoutCard label="会话身份">
              <div className="flex flex-wrap items-center gap-2">
                <GabStatusText tone={isLocal ? "success" : "info"}>
                  {isLocal ? "本机管理员" : "远程会话"}
                </GabStatusText>
                {info.resolved_server_name ? (
                  <span className="truncate font-mono text-[11px] text-ink-muted">
                    {info.resolved_server_name}
                  </span>
                ) : null}
                {!isLocal ? (
                  <GabButton
                    variant="ghost"
                    size="sm"
                    onClick={onLogout}
                    disabled={loggingOut}
                  >
                    {loggingOut ? (
                      <Loader2
                        className="h-3 w-3 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <LogOut className="h-3 w-3" aria-hidden="true" />
                    )}
                    退出登录
                  </GabButton>
                ) : null}
              </div>
            </GabReadoutCard>

            <GabReadoutCard label="Windows 防火墙">
              <div className="flex flex-wrap items-center gap-2">
                {info.firewall?.supported === false ? (
                  <GabStatusText dot={false} tone="neutral">
                    非 Windows 环境
                  </GabStatusText>
                ) : (
                  <GabStatusText tone={firewallAllowed ? "success" : "warning"}>
                    {firewallAllowed ? "已放行" : "未放行当前端口"}
                  </GabStatusText>
                )}
                {staleRulesCount > 0 ? (
                  <span className="text-[11px] text-status-warning">
                    {`${staleRulesCount} 条旧规则`}
                  </span>
                ) : null}
              </div>
            </GabReadoutCard>
          </div>

          {info.needs_restart ? (
            <GabSurfaceCard
              interactive={false}
              padding="row"
              className="flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <TriangleAlert
                  className="h-4 w-4 shrink-0 text-status-warning"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="font-medium text-ink-primary">
                    监听配置已变更，需重启后端生效
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">
                    {`${runtimeHost}:${runtimePort} → ${configuredHost}:${configuredPort}`}
                  </p>
                </div>
              </div>
              {isLocal ? (
                <GabButton
                  variant="primary"
                  size="sm"
                  onClick={onRestart}
                  disabled={restarting}
                >
                  {restarting ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  {restarting
                    ? restartAttempt > 0
                      ? `重连中 (${restartAttempt})…`
                      : "重启中…"
                    : "立即重启生效"}
                </GabButton>
              ) : null}
            </GabSurfaceCard>
          ) : null}

          {!isLocal ? (
            <GabSurfaceCard
              interactive={false}
              padding="sm"
              className="px-4 text-xs text-ink-secondary"
            >
              当前为远程只读会话，修改远程配置须在本机执行。
            </GabSurfaceCard>
          ) : null}
        </div>
      ) : null}

      {/* 扫码自动填入 PIN 全局开关 */}
      <InlineSwitchField
        label="自动填入 PIN 码"
        description="扫码时自动附带 5 分钟一次性配对码，免手动输入"
        checked={withPairingCode}
        disabled={!isLocal}
        onChange={onToggleWithPairingCode}
      />

      {/* 统一接入与配对列表（聚合多地址行 + 各单节点局域网 / 虚拟局域网 / 自定义地址行） */}
      <div className="space-y-2" data-testid="remote-access-links-list">
        {isLocal && info ? (
          <GabSurfaceCard
            padding="row"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <GabInlineTag tone="info">多地址聚合</GabInlineTag>
                <span className="text-ink-muted/40" aria-hidden="true">
                  ·
                </span>
                <span className="truncate gab-type-row-title">
                  Android 客户端多地址配对
                </span>
              </div>
              <p className="mt-1 truncate gab-type-desc">
                {shareableEndpoints.length > 0
                  ? `打包 ${shareableEndpoints.length} 条候选地址，切换网络自动回退`
                  : "打包已配置的候选地址供 Android 客户端多路寻址"}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1">
              <GabButton
                variant="primary"
                size="sm"
                aria-label="Android 客户端多地址扫码配对"
                onClick={() => onOpenPairingQr(primaryEndpoint?.base_url, "app")}
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                聚合扫码
              </GabButton>
              {allCandidateUrlsText ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    onCopyText(allCandidateUrlsText, "全部候选接入地址")
                  }
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制全部
                </GabButton>
              ) : null}
            </div>
          </GabSurfaceCard>
        ) : null}

        {shareableEndpoints.length > 0 ? (
          shareableEndpoints.map((ep) => {
            const kindTag = describeEndpointKind(ep.kind);
            const displayName = formatEndpointDisplayName(ep.label, kindTag.label);
            const desktopUrl = ep.desktop_url || `${ep.base_url}/`;
            return (
              <GabSurfaceCard
                key={ep.id}
                padding="row"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <GabInlineTag tone={kindTag.tone}>
                      {kindTag.label}
                    </GabInlineTag>
                    <span className="text-ink-muted/40" aria-hidden="true">
                      ·
                    </span>
                    <span className="truncate gab-type-row-title">
                      {displayName}
                    </span>
                  </div>
                  <p className="optical-tabular mt-1 truncate gab-type-code text-ink-secondary">
                    {ep.base_url}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <GabButton
                    variant="tonal"
                    size="sm"
                    aria-label={`扫码配对 ${ep.label}`}
                    onClick={() => onOpenPairingQr(ep.base_url, "pwa")}
                  >
                    <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                    扫码
                  </GabButton>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onCopyText(desktopUrl, `${ep.label} 控制台链接`)
                    }
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    复制网页
                  </GabButton>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onCopyText(ep.mobile_url, `${ep.label} 移动端链接`)
                    }
                  >
                    <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                    复制 /m
                  </GabButton>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label={`打开 ${ep.label}`}
                    title={`在浏览器中打开 ${desktopUrl}`}
                    onClick={() => void openExternalUrl(desktopUrl)}
                  >
                    <ExternalLink
                      className="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                  </GabButton>
                </div>
              </GabSurfaceCard>
            );
          })
        ) : !initialLoading ? (
          <GabSurfaceCard
            interactive={false}
            padding="row"
            className="gab-type-desc"
          >
            暂未检测到局域网或虚拟局域网网卡，可在下方填写自定义远程地址。
          </GabSurfaceCard>
        ) : null}

        {localEndpoint ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5">
            <span className="gab-type-meta font-mono">
              {`本机回环：${localEndpoint.base_url}`}
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <GabButton
                variant="ghost"
                size="sm"
                onClick={() => void openExternalUrl(localPreviewUrl)}
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                本机预览 /m
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                onClick={() => onCopyText(localEndpoint.base_url, "本机地址")}
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                复制本机地址
              </GabButton>
            </div>
          </div>
        ) : null}
      </div>
    </SectionGroup>
  );
}

export default RemoteConnectAndPairingSection;
