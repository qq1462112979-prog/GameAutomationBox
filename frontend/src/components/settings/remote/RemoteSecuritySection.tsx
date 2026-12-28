import { useId, useState } from "react";
import {
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  InlinePairGrid,
  InlineSettingRow,
  InlineSwitchField,
  SectionGroup,
  type SettingPresetOption,
} from "../../ui/FormPrimitives.js";
import { GabButton, OpticalInput } from "../../ui/index.js";

const REMOTE_TTL_PRESETS: readonly SettingPresetOption[] = [
  { value: 24, label: "24h" },
  { value: 168, label: "7天" },
  { value: 720, label: "30天" },
];

export interface RemoteSecuritySectionProps {
  isLocal: boolean;
  requirePin: boolean;
  pinCode: string;
  pinError: string | null;
  tokenTtlHours: number;
  allowMobileAppCors: boolean;
  corsAllowedOrigins: string[];
  generatingPin: boolean;
  onToggleRequirePin: (next: boolean) => void;
  onPinChange: (next: string) => void;
  onGeneratePin: () => void;
  onCopyPin: () => void;
  onTtlChange: (hours: number) => void;
  onToggleMobileAppCors: (next: boolean) => void;
  onAddCorsOrigin: (origin: string) => void;
  onRemoveCorsOrigin: (origin: string) => void;
}

export function RemoteSecuritySection({
  isLocal,
  requirePin,
  pinCode,
  pinError,
  tokenTtlHours,
  allowMobileAppCors,
  corsAllowedOrigins,
  generatingPin,
  onToggleRequirePin,
  onPinChange,
  onGeneratePin,
  onCopyPin,
  onTtlChange,
  onToggleMobileAppCors,
  onAddCorsOrigin,
  onRemoveCorsOrigin,
}: RemoteSecuritySectionProps) {
  const pinInputId = useId();
  const ttlInputId = useId();
  const originInputId = useId();

  const [showPin, setShowPin] = useState(false);
  const [originDraft, setOriginDraft] = useState("");
  const [originError, setOriginError] = useState<string | null>(null);

  const handleAddOrigin = () => {
    const cleaned = originDraft.trim().replace(/\/+$/, "");
    if (!cleaned) return;
    if (cleaned === "*") {
      setOriginError("不允许使用通配符 *");
      return;
    }
    try {
      const parsed = new URL(cleaned);
      if (!parsed.protocol || !parsed.hostname) throw new Error("invalid");
    } catch {
      setOriginError("请输入合法的 Origin，如 https://app.example.com");
      return;
    }
    setOriginError(null);
    onAddCorsOrigin(cleaned);
    setOriginDraft("");
  };

  return (
    <SectionGroup
      indexed
      title="安全鉴权与跨端接入"
      divider
      bodyClassName="space-y-4"
    >
      <InlinePairGrid density="relaxed">
        <InlineSwitchField
          label="强制 PIN 码鉴权"
          description="非本机访问需先验证 PIN 码"
          checked={requirePin}
          disabled={!isLocal}
          onChange={onToggleRequirePin}
        />

        <InlineSwitchField
          label="允许独立客户端跨域"
          description="放行 Android 本地壳及 WS 首帧鉴权"
          checked={allowMobileAppCors}
          disabled={!isLocal}
          onChange={onToggleMobileAppCors}
        />

        <InlineSettingRow
          label="访问 PIN 码"
          description={
            pinError ? (
              <span className="text-status-warning" role="status">
                {pinError}
              </span>
            ) : (
              "用于网页、移动端与 Android 客户端登录"
            )
          }
          htmlFor={pinInputId}
          disabled={!isLocal}
          className="md:col-span-2"
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <OpticalInput
                id={pinInputId}
                type={showPin ? "text" : "password"}
                surface="z2"
                value={pinCode}
                onChange={(event) => onPinChange(event.target.value)}
                disabled={!isLocal}
                maxLength={32}
                autoComplete="off"
                spellCheck={false}
                placeholder={isLocal ? "输入或随机生成 PIN" : "仅本机可见"}
                wrapperClassName="w-36 sm:w-44"
                className="optical-tabular font-mono text-xs tracking-[0.15em] placeholder:font-sans placeholder:tracking-normal"
              />
              {isLocal ? (
                <>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label={showPin ? "隐藏 PIN 码" : "显示明文 PIN 码"}
                    title={showPin ? "隐藏 PIN 码" : "查看明文 PIN 码"}
                    onClick={() => setShowPin((prev) => !prev)}
                  >
                    {showPin ? (
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </GabButton>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="复制 PIN 码"
                    title="复制 PIN 码"
                    onClick={onCopyPin}
                    disabled={!pinCode.trim()}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                  <GabButton
                    variant="tonal"
                    size="sm"
                    onClick={onGeneratePin}
                    disabled={generatingPin}
                  >
                    {generatingPin ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    随机生成
                  </GabButton>
                </>
              ) : null}
            </div>
          }
        />

        <InlineSettingRow
          label="令牌有效期"
          description="已授权设备的会话保持时长（1–8760 小时）"
          htmlFor={ttlInputId}
          disabled={!isLocal}
          className="md:col-span-2"
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <div className="flex items-center gap-1">
                {REMOTE_TTL_PRESETS.map((preset) => {
                  const active = tokenTtlHours === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      disabled={!isLocal}
                      onClick={() => onTtlChange(preset.value)}
                      className={[
                        "h-7 cursor-pointer rounded-opt-sm px-2.5 gab-type-code transition-colors disabled:cursor-not-allowed",
                        active
                          ? "bg-surface-3 font-medium text-ink-primary"
                          : "text-ink-muted hover:bg-surface-2 hover:text-ink-secondary",
                      ].join(" ")}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <OpticalInput
                id={ttlInputId}
                type="number"
                inputMode="numeric"
                surface="z2"
                min={1}
                max={8760}
                step={1}
                value={String(tokenTtlHours)}
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  if (Number.isFinite(parsed)) {
                    onTtlChange(Math.max(1, Math.min(8760, Math.round(parsed))));
                  }
                }}
                disabled={!isLocal}
                wrapperClassName="w-24 shrink-0"
                className="optical-tabular text-right font-mono text-xs"
              />
              <span className="gab-type-meta shrink-0">小时</span>
            </div>
          }
        />

        {isLocal ? (
          <InlineSettingRow
            label="跨域白名单 Origin"
            description={
              originError ? (
                <span className="text-status-danger" role="alert">
                  {originError}
                </span>
              ) : (
                "自建第三方前端时选填"
              )
            }
            htmlFor={originInputId}
            className="md:col-span-2"
            control={
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <OpticalInput
                  id={originInputId}
                  type="text"
                  surface="z2"
                  value={originDraft}
                  onChange={(event) => {
                    setOriginDraft(event.target.value);
                    if (originError) setOriginError(null);
                  }}
                  placeholder="https://my-ui.example.com"
                  aria-label="新增允许的 CORS Origin"
                  autoComplete="off"
                  spellCheck={false}
                  wrapperClassName="w-52 sm:w-64"
                  className="font-mono text-xs"
                />
                <GabButton
                  variant="secondary"
                  size="sm"
                  onClick={handleAddOrigin}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  添加 Origin
                </GabButton>
              </div>
            }
          />
        ) : null}
      </InlinePairGrid>

      {isLocal && corsAllowedOrigins.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {corsAllowedOrigins.map((origin) => (
            <span
              key={origin}
              className="inline-flex items-center gap-1.5 rounded-opt-sm bg-surface-1 px-2.5 py-1 font-mono text-[11px] text-ink-secondary"
            >
              {origin}
              <button
                type="button"
                onClick={() => onRemoveCorsOrigin(origin)}
                className="text-ink-muted transition-colors hover:text-status-danger"
                aria-label={`移除 CORS Origin ${origin}`}
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </SectionGroup>
  );
}

export default RemoteSecuritySection;
