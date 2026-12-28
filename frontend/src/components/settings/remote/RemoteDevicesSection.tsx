import { Loader2, ShieldX, Trash2 } from "lucide-react";
import type { RemoteDeviceSession } from "../../../api/types.js";
import { SectionGroup } from "../../ui/FormPrimitives.js";
import {
  GabButton,
  GabInlineTag,
  GabSurfaceCard,
} from "../../ui/index.js";
import {
  describeClientType,
  formatExpiryDate,
  formatRelativeTime,
} from "./remoteHelpers.js";

export interface RemoteDevicesSectionProps {
  devices: RemoteDeviceSession[];
  revokingDeviceId: string | null;
  revokingAll: boolean;
  onRevokeDevice: (device: RemoteDeviceSession) => void;
  onRevokeAllDevices: () => void;
}

/**
 * Section 04: Connected & authorized remote device management with individual and bulk revocation.
 */
export function RemoteDevicesSection({
  devices,
  revokingDeviceId,
  revokingAll,
  onRevokeDevice,
  onRevokeAllDevices,
}: RemoteDevicesSectionProps) {
  return (
    <SectionGroup
      indexed
      title="远程设备管理"
      description="展示已授权会话及免 PIN 模式下的活动远程客户端。"
      divider
      actions={
        devices.length > 0 ? (
          <GabButton
            variant="danger"
            size="sm"
            onClick={onRevokeAllDevices}
            disabled={revokingAll}
          >
            {revokingAll ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldX className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            全部移除
          </GabButton>
        ) : undefined
      }
      bodyClassName="space-y-2"
    >
      {devices.length === 0 ? (
        <GabSurfaceCard
          interactive={false}
          padding="row"
          className="gab-type-desc"
        >
          暂无已接入的远程设备。
        </GabSurfaceCard>
      ) : (
        <div className="space-y-2" data-testid="remote-devices-list">
          {devices.map((device) => {
            const clientTag = describeClientType(device.client_type);
            const isOpenAccess = device.auth_mode === "open_access";
            const busy = revokingDeviceId === device.device_id;
            return (
              <GabSurfaceCard
                key={device.device_id}
                padding="row"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate gab-type-row-title">
                      {device.device_name || "未命名设备"}
                    </span>
                    <span className="text-ink-muted/40" aria-hidden="true">
                      ·
                    </span>
                    <GabInlineTag tone={clientTag.tone}>
                      {clientTag.label}
                    </GabInlineTag>
                    {isOpenAccess ? (
                      <>
                        <span className="text-ink-muted/40" aria-hidden="true">
                          ·
                        </span>
                        <GabInlineTag tone="warning">免 PIN 接入</GabInlineTag>
                      </>
                    ) : null}
                    {device.app_version ? (
                      <span className="gab-type-meta font-mono">
                        {`v${device.app_version}`}
                      </span>
                    ) : null}
                    {device.is_current ? (
                      <>
                        <span className="text-ink-muted/40" aria-hidden="true">
                          ·
                        </span>
                        <GabInlineTag tone="neutral">当前会话</GabInlineTag>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-1 gab-type-meta">
                    {[
                      `最近活跃 ${formatRelativeTime(device.last_seen_at)}`,
                      device.last_ip ? `IP ${device.last_ip}` : "",
                      !isOpenAccess && device.expires_at
                        ? `有效期至 ${formatExpiryDate(device.expires_at)}`
                        : isOpenAccess
                          ? "开启 PIN 鉴权后支持吊销会话"
                          : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>

                <GabButton
                  variant="ghost"
                  size="sm"
                  disabled={busy || revokingAll}
                  aria-label={`${isOpenAccess ? "移除设备记录" : "吊销设备"} ${device.device_name || device.device_id}`}
                  onClick={() => onRevokeDevice(device)}
                >
                  {busy ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {isOpenAccess ? "移除记录" : "踢下线"}
                </GabButton>
              </GabSurfaceCard>
            );
          })}
        </div>
      )}
    </SectionGroup>
  );
}

export default RemoteDevicesSection;
