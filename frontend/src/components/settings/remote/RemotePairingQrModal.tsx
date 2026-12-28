import { useEffect, useMemo, useState } from "react";
import {
  Clock,
  Copy,
  Loader2,
  RefreshCw,
  Smartphone,
} from "lucide-react";
import type {
  RemoteEndpointItem,
  RemotePairingQrResponse,
} from "../../../api/types.js";
import { ModalShell } from "../../overlay/index.js";
import { GabBadge, GabButton } from "../../ui/index.js";
import {
  encodeQrSvgDataUri,
  formatCountdown,
} from "./remoteHelpers.js";

export interface RemotePairingQrModalProps {
  open: boolean;
  mode: "pwa" | "app";
  targetEndpoint: RemoteEndpointItem | null;
  withPairingCode: boolean;
  loading: boolean;
  result: RemotePairingQrResponse | null;
  expiresAt: number;
  error: string | null;
  onClose: () => void;
  onRegenerate: () => void;
  onCopyText: (text: string, label: string) => void;
}

/**
 * SSOT modal dialog (`ModalShell`, `heightMode="auto"`) for scanning or copying
 * PWA / Android multi-endpoint pairing QR codes.
 *
 * Keeps the 1Hz pairing-code countdown timer isolated inside the modal so the
 * main RemotePortalTab never re-renders on every tick.
 */
export function RemotePairingQrModal({
  open,
  mode,
  targetEndpoint,
  withPairingCode,
  loading,
  result,
  expiresAt,
  error,
  onClose,
  onRegenerate,
  onCopyText,
}: RemotePairingQrModalProps) {
  const [remainingSec, setRemainingSec] = useState(0);

  useEffect(() => {
    if (!open || !expiresAt) {
      setRemainingSec(0);
      return;
    }
    const computeRemaining = () =>
      Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));

    const initial = computeRemaining();
    setRemainingSec(initial);
    if (initial <= 0) return;

    const timer = window.setInterval(() => {
      const next = computeRemaining();
      setRemainingSec(next);
      if (next <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, expiresAt]);

  const qrSrc = useMemo(() => encodeQrSvgDataUri(result?.svg), [result?.svg]);
  const effectiveMode = result?.mode ?? mode;
  const hasPairingCode = Boolean((result?.ttl_seconds ?? 0) > 0);
  const expired = hasPairingCode && expiresAt > 0 && remainingSec === 0;
  const canCopyLink = Boolean(result?.url) && !expired && !loading;

  const modalTitle =
    effectiveMode === "app"
      ? "Android 客户端多地址配对"
      : "移动端 PWA 扫码配对";

  const modalDescription =
    effectiveMode === "app"
      ? "使用 GAB Android 客户端扫描下方二维码，将自动导入全部局域网、虚拟局域网与自定义备用地址。"
      : targetEndpoint
        ? `目标接入地址：${targetEndpoint.label}（${targetEndpoint.base_url}）`
        : "使用手机浏览器或系统相机扫描下方二维码即可直接进入移动端控制台。";

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      eyebrow="REMOTE PAIRING"
      title={modalTitle}
      description={modalDescription}
      size="md"
      heightMode="auto"
      panelTestId="remote-pairing-qr-modal"
      footer={
        <>
          <GabButton
            variant="ghost"
            size="md"
            onClick={onRegenerate}
            disabled={loading}
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            重新生成
          </GabButton>
          <div className="flex items-center gap-2">
            {result?.url ? (
              <GabButton
                variant="primary"
                size="md"
                disabled={!canCopyLink}
                onClick={() =>
                  onCopyText(
                    result.url ?? "",
                    effectiveMode === "app" ? "Android 配对链接" : "配对链接",
                  )
                }
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                {effectiveMode === "app"
                  ? "复制 gab:// 配对链接"
                  : "复制配对链接"}
              </GabButton>
            ) : null}
            <GabButton variant="secondary" size="md" onClick={onClose}>
              关闭
            </GabButton>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {/* 状态徽章行 */}
        <div className="flex flex-wrap items-center gap-2">
          <GabBadge
            size="sm"
            tone={effectiveMode === "app" ? "running" : "success"}
          >
            {effectiveMode === "app" ? (
              <span className="inline-flex items-center gap-1">
                <Smartphone className="h-3 w-3" aria-hidden="true" />
                Android 多地址模式
              </span>
            ) : (
              "移动端 PWA 模式"
            )}
          </GabBadge>

          {hasPairingCode ? (
            <GabBadge size="sm" tone={expired ? "danger" : "warning"}>
              <Clock className="h-3 w-3" aria-hidden="true" />
              {expired
                ? "一次性配对码已过期，请点击重新生成"
                : `一次性免密配对码剩余 ${formatCountdown(remainingSec)}`}
            </GabBadge>
          ) : withPairingCode && loading ? (
            <GabBadge size="sm" tone="neutral">
              正在签发 5 分钟一次性配对码…
            </GabBadge>
          ) : (
            <GabBadge size="sm" tone="neutral">
              不含一次性配对码（按当前 PIN 规则鉴权）
            </GabBadge>
          )}
        </div>

        {/* 固定尺寸二维码容器（避免重新生成时弹窗高度跳动） */}
        <div className="flex flex-col items-center gap-3">
          <div className="relative flex h-52 w-52 items-center justify-center rounded-opt-lg bg-white p-3">
            {loading && !qrSrc ? (
              <div className="flex flex-col items-center gap-2 text-xs text-neutral-500">
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                <span>生成二维码中…</span>
              </div>
            ) : qrSrc ? (
              <>
                <img
                  src={qrSrc}
                  alt="移动端配对二维码"
                  className={`h-44 w-44 object-contain transition-opacity ${
                    loading || expired ? "opacity-35" : "opacity-100"
                  }`}
                />
                {loading ? (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Loader2
                      className="h-6 w-6 animate-spin text-neutral-800"
                      aria-hidden="true"
                    />
                  </div>
                ) : null}
              </>
            ) : error ? (
              <p className="px-3 text-center text-xs text-red-600">{error}</p>
            ) : null}
          </div>

          {expired ? (
            <p className="text-xs text-status-danger">
              当前一次性配对码已失效，请点击左下角「重新生成」获取新二维码。
            </p>
          ) : null}
        </div>

        {/* 配对链接文本 */}
        {result?.url ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-ink-muted">
              {effectiveMode === "app"
                ? "Android 客户端配对 URI（gab://）"
                : "移动端配对链接"}
            </p>
            <div className="break-all rounded-opt-md bg-surface-2 px-3 py-2 font-mono text-[11px] text-ink-primary select-all">
              {result.url}
            </div>
          </div>
        ) : null}

        {/* Android 多地址候选列表 */}
        {result?.app_payload?.candidate_urls &&
        result.app_payload.candidate_urls.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-ink-muted">
              {`已打包 ${result.app_payload.candidate_urls.length} 个候选接入地址（客户端按局域网 → 虚拟局域网 → 自定义自动择优）`}
            </p>
            <div className="max-h-28 space-y-1 overflow-y-auto rounded-opt-md bg-surface-2 px-3 py-2">
              {result.app_payload.candidate_urls.map((candidate, idx) => (
                <div
                  key={candidate}
                  className="flex items-center gap-2 font-mono text-[11px] text-ink-secondary"
                >
                  <span className="shrink-0 text-ink-muted">
                    {idx === 0 ? "首选" : `#${idx + 1}`}
                  </span>
                  <span className="truncate">{candidate}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}

export default RemotePairingQrModal;
