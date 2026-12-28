import { useId, useMemo, useState } from "react";
import {
  Loader2,
  Plus,
  RotateCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import type {
  CustomRemoteEndpointItem,
  RemoteInfoResponse,
  RemoteLanInterfaceItem,
} from "../../../api/types.js";
import type { AutoSaveStatus } from "../../../hooks/useAutoSave.js";
import { OpticalSelect } from "../../../optical/react/index.js";
import { AutoSaveStatusIndicator } from "../../tools/AutoSaveStatus.js";
import {
  InlinePairGrid,
  InlineSettingRow,
  InlineSwitchField,
  SectionGroup,
} from "../../ui/FormPrimitives.js";
import {
  GabButton,
  GabInlineTag,
  GabStatusText,
  GabSurfaceCard,
  OpticalInput,
} from "../../ui/index.js";
import { validatePortInput } from "./remoteHelpers.js";

export interface RemoteNetworkSectionProps {
  info: RemoteInfoResponse | null;
  isLocal: boolean;
  saveStatus: AutoSaveStatus;
  saveError: string | null;
  enabled: boolean;
  portDraft: string;
  listenHost: string;
  serverName: string;
  primaryCustomUrl: string;
  customUrls: CustomRemoteEndpointItem[];
  lanInterfaces: RemoteLanInterfaceItem[];
  firewallBusy: boolean;
  restarting: boolean;
  restartAttempt: number;
  onToggleEnabled: (next: boolean) => void;
  onPortChange: (next: string) => void;
  onListenHostChange: (next: string) => void;
  onServerNameChange: (next: string) => void;
  onPrimaryCustomUrlChange: (next: string) => void;
  onAddCustomUrl: (label: string, url: string) => void;
  onRemoveCustomUrl: (id: string) => void;
  onAllowFirewall: () => void;
  onRevokeFirewall: () => void;
  onRestart: () => void;
}

export function RemoteNetworkSection({
  info,
  isLocal,
  saveStatus,
  saveError,
  enabled,
  portDraft,
  listenHost,
  serverName,
  primaryCustomUrl,
  customUrls,
  lanInterfaces,
  firewallBusy,
  restarting,
  restartAttempt,
  onToggleEnabled,
  onPortChange,
  onListenHostChange,
  onServerNameChange,
  onPrimaryCustomUrlChange,
  onAddCustomUrl,
  onRemoveCustomUrl,
  onAllowFirewall,
  onRevokeFirewall,
  onRestart,
}: RemoteNetworkSectionProps) {
  const portInputId = useId();
  const serverNameInputId = useId();
  const customUrlInputId = useId();

  const [extraLabel, setExtraLabel] = useState("");
  const [extraUrl, setExtraUrl] = useState("");
  const [extraUrlError, setExtraUrlError] = useState<string | null>(null);

  const portValidation = useMemo(() => validatePortInput(portDraft), [portDraft]);
  const firewallSupported = info?.firewall?.supported !== false;
  const firewallAllowed = info?.firewall?.allowed === true;
  const staleRulesCount = info?.firewall?.stale_rules?.length ?? 0;
  const firewallCleanlyAllowed = firewallAllowed && staleRulesCount === 0;

  const bindHostOptions = useMemo(() => {
    const opts = [{ value: "", label: "全部网卡 (0.0.0.0)" }];
    for (const item of lanInterfaces) {
      if (!item.ip) continue;
      opts.push({
        value: item.ip,
        label: `仅绑定 ${item.label} (${item.ip})`,
      });
    }
    if (listenHost && !opts.some((o) => o.value === listenHost)) {
      opts.push({ value: listenHost, label: `仅绑定 ${listenHost}` });
    }
    return opts;
  }, [lanInterfaces, listenHost]);

  const handleAddExtra = () => {
    const cleaned = extraUrl.trim();
    if (!cleaned) {
      setExtraUrlError("请输入有效的 http:// 或 https:// 地址");
      return;
    }
    const normalized =
      cleaned.startsWith("http://") || cleaned.startsWith("https://")
        ? cleaned
        : `http://${cleaned}`;
    try {
      const parsed = new URL(normalized);
      if (!parsed.hostname) throw new Error("invalid");
    } catch {
      setExtraUrlError("地址格式无效，请检查后重试");
      return;
    }
    setExtraUrlError(null);
    onAddCustomUrl(
      extraLabel.trim() || "备用地址",
      normalized.replace(/\/+$/, ""),
    );
    setExtraLabel("");
    setExtraUrl("");
  };

  return (
    <SectionGroup
      indexed
      title="网络监听与端口配置"
      divider
      actions={
        !isLocal ? (
          <GabInlineTag>仅本机可编辑</GabInlineTag>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <AutoSaveStatusIndicator
              status={saveStatus}
              errorMessage={saveError}
            />
            {firewallSupported ? (
              <>
                <GabStatusText
                  tone={firewallCleanlyAllowed ? "success" : "warning"}
                >
                  {firewallCleanlyAllowed
                    ? "防火墙已放行"
                    : staleRulesCount > 0
                      ? "含旧端口规则"
                      : "防火墙未放行"}
                </GabStatusText>
                <GabButton
                  size="sm"
                  variant={firewallCleanlyAllowed ? "ghost" : "tonal"}
                  onClick={
                    firewallCleanlyAllowed ? onRevokeFirewall : onAllowFirewall
                  }
                  disabled={firewallBusy}
                  title={
                    firewallCleanlyAllowed
                      ? "清理 GAB 添加的 Windows 防火墙放行规则"
                      : staleRulesCount > 0
                        ? "放行当前端口并清理旧端口残留规则"
                        : "自动放行当前端口的 Windows 防火墙入站连接"
                  }
                >
                  {firewallBusy ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : firewallCleanlyAllowed ? (
                    <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {firewallCleanlyAllowed
                    ? "清理防火墙"
                    : staleRulesCount > 0
                      ? "修复防火墙"
                      : "放行防火墙"}
                </GabButton>
              </>
            ) : null}
            <GabButton
              size="sm"
              variant={info?.needs_restart ? "primary" : "tonal"}
              onClick={onRestart}
              disabled={restarting}
            >
              {restarting ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {restarting
                ? restartAttempt > 0
                  ? `重连中 (${restartAttempt})…`
                  : "重启中…"
                : "重启后端"}
            </GabButton>
          </div>
        )
      }
      bodyClassName="space-y-4"
    >
      <InlinePairGrid density="relaxed">
        <InlineSwitchField
          label="启用远程监听"
          description="允许局域网或虚拟局域网访问（重启生效）"
          checked={enabled}
          disabled={!isLocal}
          onChange={onToggleEnabled}
        />

        <InlineSettingRow
          label="监听端口"
          description={
            portValidation.error ? (
              <span className="text-status-danger" role="alert">
                {portValidation.error}
              </span>
            ) : (
              `1024–65535（当前：${info?.runtime_port ?? 8765}）`
            )
          }
          htmlFor={portInputId}
          disabled={!isLocal}
          control={
            <OpticalInput
              id={portInputId}
              type="number"
              inputMode="numeric"
              surface="z2"
              min={1024}
              max={65535}
              step={1}
              value={portDraft}
              onChange={(event) => onPortChange(event.target.value)}
              disabled={!isLocal}
              aria-invalid={Boolean(portValidation.error)}
              wrapperClassName="w-28 shrink-0"
              className="optical-tabular text-right font-mono text-xs"
            />
          }
        />

        <InlineSettingRow
          label="监听网卡"
          description={
            enabled ? "默认全部网卡，可限定单个网卡" : "开启远程监听后生效"
          }
          disabled={!isLocal || !enabled}
          control={
            <OpticalSelect
              value={listenHost}
              options={bindHostOptions}
              onChange={onListenHostChange}
              disabled={!isLocal || !enabled}
              ariaLabel="监听网卡范围"
              size="md"
              className="w-full sm:w-48"
              triggerClassName="w-full"
            />
          }
        />

        <InlineSettingRow
          label="主机别名"
          description="留空默认使用计算机名"
          htmlFor={serverNameInputId}
          disabled={!isLocal}
          control={
            <OpticalInput
              id={serverNameInputId}
              type="text"
              surface="z2"
              maxLength={64}
              value={serverName}
              onChange={(event) => onServerNameChange(event.target.value)}
              disabled={!isLocal}
              placeholder={info?.resolved_server_name || "例如：挂机主机"}
              autoComplete="off"
              wrapperClassName="w-40 sm:w-48"
              className="text-xs"
            />
          }
        />

        <InlineSettingRow
          label="自定义远程地址"
          description="反代域名、MagicDNS 或公网映射（选填）"
          htmlFor={customUrlInputId}
          disabled={!isLocal}
          className="md:col-span-2"
          control={
            <OpticalInput
              id={customUrlInputId}
              type="text"
              surface="z2"
              value={primaryCustomUrl}
              onChange={(event) => onPrimaryCustomUrlChange(event.target.value)}
              disabled={!isLocal}
              placeholder="https://gab.example.com"
              autoComplete="off"
              spellCheck={false}
              wrapperClassName="w-56 sm:w-72"
              className="font-mono text-xs"
            />
          }
        />
      </InlinePairGrid>

      {/* 备用远程地址（Android 多地址回退） */}
      {isLocal || customUrls.length > 1 ? (
        <div className="space-y-2.5">
          {customUrls.length > 1 ? (
            <div className="space-y-2">
              {customUrls.slice(1).map((item) => (
                <GabSurfaceCard
                  key={item.id}
                  padding="sm"
                  className="flex flex-wrap items-center justify-between gap-2 px-4"
                >
                  <div className="min-w-0 flex-1">
                    <span className="gab-type-row-title">{item.label}</span>
                    <span className="ml-2.5 break-all gab-type-code text-ink-muted">
                      {item.url}
                    </span>
                  </div>
                  {isLocal ? (
                    <GabButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      onClick={() => onRemoveCustomUrl(item.id)}
                      aria-label={`删除 ${item.label}`}
                      title={`删除 ${item.label}`}
                    >
                      <Trash2
                        className="h-3.5 w-3.5 text-status-danger"
                        aria-hidden="true"
                      />
                    </GabButton>
                  ) : null}
                </GabSurfaceCard>
              ))}
            </div>
          ) : null}

          {isLocal ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <OpticalInput
                  type="text"
                  surface="z2"
                  value={extraLabel}
                  onChange={(event) => setExtraLabel(event.target.value)}
                  placeholder="备注（如 FRP）"
                  aria-label="新增自定义地址名称"
                  wrapperClassName="w-32 sm:w-40"
                  className="text-xs"
                />
                <OpticalInput
                  type="text"
                  surface="z2"
                  value={extraUrl}
                  onChange={(event) => {
                    setExtraUrl(event.target.value);
                    if (extraUrlError) setExtraUrlError(null);
                  }}
                  placeholder="https://backup.example.com（选填）"
                  aria-label="新增自定义远程地址"
                  wrapperClassName="min-w-[180px] flex-1"
                  className="font-mono text-xs"
                />
                <GabButton
                  variant="secondary"
                  size="sm"
                  onClick={handleAddExtra}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  添加备用地址
                </GabButton>
              </div>
              {extraUrlError ? (
                <p className="optical-field-error" role="alert">
                  {extraUrlError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </SectionGroup>
  );
}

export default RemoteNetworkSection;
