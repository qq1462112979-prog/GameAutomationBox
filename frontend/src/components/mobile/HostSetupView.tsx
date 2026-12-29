import { useCallback, useState, type FormEvent } from "react";
import { Link2, QrCode, ShieldCheck, Wifi } from "lucide-react";
import {
  getApiBaseUrl,
  loginRemotePin,
  pairRemoteWithCode,
  setApiBaseUrl,
} from "../../api/client.js";
import type { RemoteHandshakeResponse } from "../../api/types.js";
import {
  EndpointRaceError,
  raceHostEndpoints,
  type EndpointRaceAttempt,
  type EndpointRouteInfo,
} from "../../mobile/endpointRacer.js";
import { hostStore } from "../../mobile/hostStore.js";
import {
  getMobileClientMeta,
  scanQrCode,
} from "../../mobile/nativeBridge.js";
import {
  parsePairingPayload,
  type ParsedPairPayload,
} from "../../mobile/pairUri.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabLogo } from "../ui/GabLogo.js";
import {
  GabButton,
  GabInlineTag,
  GabStatusText,
  GabSurfaceCard,
  OpticalInput,
  type GabStatusTone,
} from "../ui/index.js";

export interface HostSetupViewProps {
  onConnected: (
    serverId: string,
    matchedUrl: string,
    handshake: RemoteHandshakeResponse,
  ) => void;
  onCancel?: () => void;
  showHeading?: boolean;
  className?: string;
}

interface PendingAuth {
  parsed: ParsedPairPayload;
  matchedUrl: string;
  handshake: RemoteHandshakeResponse;
}

interface AuthResultLike {
  success?: boolean;
  token?: string;
  device_id?: string;
  expires_at?: number;
  server_id?: string;
  server_name?: string;
  message?: string;
  error?: string;
}

function routeLabel(route: EndpointRouteInfo): string {
  if (route.kind === "lan") return "LAN";
  if (route.kind === "tailscale") return "Tailscale";
  if (route.kind === "astral") return "Astral";
  return route.label || "自定义远程";
}

function attemptReasonLabel(reason: EndpointRaceAttempt["reason"]): string {
  switch (reason) {
    case "timeout":
      return "探测超时";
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

function attemptTone(attempt: EndpointRaceAttempt): GabStatusTone {
  return attempt.ok ? "success" : "danger";
}

function normalizeManualInput(raw: string): ParsedPairPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^gab:/i.test(trimmed)) {
    return parsePairingPayload(trimmed);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return parsePairingPayload(trimmed);
  }
  if (/^[a-z0-9.\-[\]:]+(?:\/|$)/i.test(trimmed)) {
    return parsePairingPayload(`http://${trimmed}`);
  }
  return null;
}

async function buildClientMeta(): Promise<{
  device_name: string;
  client_type: string;
  app_version: string;
}> {
  try {
    const meta = await getMobileClientMeta();
    return {
      device_name: meta.deviceName,
      client_type: meta.clientType,
      app_version: meta.appVersion,
    };
  } catch {
    return {
      device_name: "GAB Mobile",
      client_type: "android_app",
      app_version: "",
    };
  }
}

function responseError(res: AuthResultLike | null | undefined, fallback: string): string {
  if (res && typeof res.error === "string" && res.error.trim()) return res.error.trim();
  if (res && typeof res.message === "string" && res.message.trim()) return res.message.trim();
  return fallback;
}

function hostLabelFromUrl(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

export function HostSetupView({
  onConnected,
  onCancel,
  showHeading = true,
  className = "",
}: HostSetupViewProps) {
  const [payloadInput, setPayloadInput] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<EndpointRaceAttempt[]>([]);
  const [pendingAuth, setPendingAuth] = useState<PendingAuth | null>(null);
  const [authPin, setAuthPin] = useState("");

  const working = busy || scanning;

  const persistHost = useCallback(
    async (
      parsed: ParsedPairPayload,
      matchedUrl: string,
      handshake: RemoteHandshakeResponse,
      authResult?: AuthResultLike,
    ): Promise<void> => {
      const serverId = (
        authResult?.server_id ||
        handshake.server_id ||
        parsed.serverId ||
        ""
      ).trim();
      if (!serverId) {
        throw new Error("主机未返回 server_id，无法保存主机");
      }
      const serverName =
        handshake.server_name ||
        parsed.serverName ||
        authResult?.server_name ||
        hostLabelFromUrl(matchedUrl) ||
        serverId;
      const candidateUrls = [...parsed.candidateUrls];
      if (matchedUrl && !candidateUrls.includes(matchedUrl)) {
        candidateUrls.unshift(matchedUrl);
      }
      const existing = hostStore.getHost(serverId);
      const issuedToken =
        typeof authResult?.token === "string" ? authResult.token.trim() : "";
      const token = issuedToken || existing?.token || "";
      await hostStore.upsertHost({
        serverId,
        serverName,
        candidateUrls,
        lastActiveUrl: matchedUrl,
        token,
        deviceId: authResult?.device_id || existing?.deviceId || "",
        expiresAt:
          typeof authResult?.expires_at === "number"
            ? authResult.expires_at
            : existing?.expiresAt ?? 0,
        authMode: token ? "token" : existing?.authMode || "none",
        lastConnectedAt: Date.now(),
      });
      await hostStore.setActiveHost(serverId);
      setPendingAuth(null);
      setAuthPin("");
      onConnected(serverId, matchedUrl, handshake);
    },
    [onConnected],
  );

  const connectWithPayload = useCallback(
    async (parsed: ParsedPairPayload, pinOverride?: string): Promise<void> => {
      const candidateUrls = parsed.candidateUrls.filter(Boolean);
      if (candidateUrls.length === 0) {
        setError("配对信息中缺少可用主机地址");
        return;
      }
      setBusy(true);
      setError(null);
      setAttempts([]);
      setPendingAuth(null);
      try {
        const race = await raceHostEndpoints({
          candidateUrls,
          expectedServerId: parsed.serverId || null,
        });
        setAttempts(race.attempts);
        // Point the API client at the matched host before any auth exchange.
        setApiBaseUrl(race.matchedUrl);
        const clientMeta = await buildClientMeta();

        if (race.handshake.auth_required) {
          const parsedCode = (parsed.code || "").trim();
          if (parsedCode) {
            const res = await pairRemoteWithCode(parsedCode, true, clientMeta);
            if (!res || res.success === false) {
              throw new Error(responseError(res, "配对码验证失败，请重新生成二维码"));
            }
            await persistHost(parsed, race.matchedUrl, race.handshake, res);
            return;
          }
          const pin = (pinOverride ?? "").trim();
          if (pin) {
            const res = await loginRemotePin(pin, true, clientMeta);
            if (!res || res.success === false) {
              throw new Error(responseError(res, "PIN 验证失败"));
            }
            await persistHost(parsed, race.matchedUrl, race.handshake, res);
            return;
          }
          // Auth required with no code/PIN yet: prompt inline for PIN.
          setPendingAuth({
            parsed,
            matchedUrl: race.matchedUrl,
            handshake: race.handshake,
          });
          setAuthPin("");
          return;
        }

        await persistHost(parsed, race.matchedUrl, race.handshake);
      } catch (err) {
        if (err instanceof EndpointRaceError) {
          setAttempts(err.attempts);
        }
        setError(describeError(err, "连接主机失败"));
      } finally {
        setBusy(false);
      }
    },
    [persistHost],
  );

  const handleScanQr = useCallback(async () => {
    if (working) return;
    setError(null);
    setAttempts([]);
    setScanning(true);
    try {
      const raw = await scanQrCode();
      if (!raw) {
        setError("未能读取二维码，请重试或手动输入配对信息");
        return;
      }
      const parsed = parsePairingPayload(raw);
      if (!parsed) {
        setError("二维码内容无法识别为 GAB 配对链接");
        return;
      }
      setScanning(false);
      await connectWithPayload(parsed);
    } catch (err) {
      setError(describeError(err, "扫码失败"));
    } finally {
      setScanning(false);
    }
  }, [working, connectWithPayload]);

  const handleManualSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (working) return;
      const raw = payloadInput.trim();
      if (!raw) {
        setError("请输入配对链接或主机地址");
        return;
      }
      const parsed = normalizeManualInput(raw);
      if (!parsed) {
        setError("无法识别配对链接或主机地址");
        return;
      }
      const pin = pinInput.trim();
      await connectWithPayload(parsed, pin || undefined);
    },
    [working, payloadInput, pinInput, connectWithPayload],
  );

  const handleAuthPinSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!pendingAuth || working) return;
      const pin = authPin.trim();
      if (!pin) {
        setError("请输入主机 PIN 码");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        setApiBaseUrl(pendingAuth.matchedUrl);
        const clientMeta = await buildClientMeta();
        const res = await loginRemotePin(pin, true, clientMeta);
        if (!res || res.success === false) {
          throw new Error(responseError(res, "PIN 验证失败"));
        }
        await persistHost(
          pendingAuth.parsed,
          pendingAuth.matchedUrl,
          pendingAuth.handshake,
          res,
        );
      } catch (err) {
        setError(describeError(err, "PIN 验证失败"));
      } finally {
        setBusy(false);
      }
    },
    [pendingAuth, working, persistHost],
  );

  const currentBaseUrl = getApiBaseUrl();

  return (
    <div
      className={`mx-auto flex w-full max-w-md flex-col gap-3 ${className}`}
      data-testid="host-setup-view"
    >
      {showHeading ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <GabLogo className="h-6 w-6 shrink-0 text-ink-primary" />
            <p className="gab-eyebrow">GAB REMOTE</p>
          </div>
          <h1 className="optical-display-cjk text-lg font-semibold text-ink-primary">
            连接你的 GAB 主机
          </h1>
          <p className="text-xs leading-5 text-ink-secondary">
            扫描电脑端「远程访问」中的配对二维码，或粘贴配对链接 / 输入主机地址。
          </p>
        </div>
      ) : null}

      <GabSurfaceCard padding="sm" interactive={false}>
        <div className="flex items-center gap-2">
          <QrCode className="h-4 w-4 shrink-0 text-accent-fg" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-medium text-ink-primary">扫码配对主机</h2>
            <p className="mt-0.5 text-[11px] leading-5 text-ink-muted">
              使用本机摄像头离线识别 ZXing 二维码，自动发现 LAN / Tailscale 线路。
            </p>
          </div>
        </div>
        <GabButton
          variant="primary"
          size="lg"
          className="mt-3 w-full"
          disabled={working}
          onClick={() => void handleScanQr()}
        >
          <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
          {scanning ? "正在打开相机…" : "扫码配对主机"}
        </GabButton>
      </GabSurfaceCard>

      <GabSurfaceCard padding="sm" interactive={false}>
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <h2 className="text-sm font-medium text-ink-primary">手动连接</h2>
        </div>
        <form className="mt-3 flex flex-col gap-2.5" onSubmit={(e) => void handleManualSubmit(e)} noValidate>
          <label className="flex flex-col gap-1.5">
            <span className="gab-eyebrow">配对链接或主机地址</span>
            <OpticalInput
              value={payloadInput}
              onChange={(event) => {
                setPayloadInput(event.target.value);
                if (error) setError(null);
              }}
              placeholder="gab://pair?v=2... 或 http://192.168.1.10:8765"
              mono
              size="md"
              disabled={working}
              aria-label="配对链接或主机地址"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="gab-eyebrow">访问 PIN（可选）</span>
            <OpticalInput
              value={pinInput}
              onChange={(event) => {
                setPinInput(event.target.value);
                if (error) setError(null);
              }}
              placeholder="如主机启用了 PIN 验证则填写"
              size="md"
              type="password"
              disabled={working}
              aria-label="访问 PIN（可选）"
            />
          </label>
          <GabButton
            type="submit"
            variant="tonal"
            size="lg"
            className="w-full"
            disabled={working}
          >
            <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            {busy ? "正在连接…" : "连接并保存主机"}
          </GabButton>
        </form>
      </GabSurfaceCard>

      {pendingAuth ? (
        <GabSurfaceCard
          padding="sm"
          interactive={false}
          active
          data-testid="host-setup-pin-prompt"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-status-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium text-ink-primary">该主机需要 PIN 验证</h2>
              <p className="mt-0.5 text-[11px] leading-5 text-ink-muted">
                已连接 {pendingAuth.matchedUrl}，请输入电脑端显示的访问 PIN。
              </p>
            </div>
          </div>
          <form className="mt-3 flex flex-col gap-2.5" onSubmit={(e) => void handleAuthPinSubmit(e)} noValidate>
            <OpticalInput
              value={authPin}
              onChange={(event) => {
                setAuthPin(event.target.value);
                if (error) setError(null);
              }}
              placeholder="输入访问 PIN"
              size="md"
              type="password"
              mono
              disabled={working}
              autoFocus
              aria-label="主机访问 PIN"
            />
            <div className="flex items-center gap-2">
              <GabButton
                type="submit"
                variant="primary"
                size="md"
                className="flex-1"
                disabled={working}
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? "验证中…" : "验证并连接"}
              </GabButton>
              <GabButton
                variant="ghost"
                size="md"
                disabled={working}
                onClick={() => {
                  setPendingAuth(null);
                  setAuthPin("");
                  setError(null);
                }}
              >
                取消
              </GabButton>
            </div>
          </form>
        </GabSurfaceCard>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-opt-md bg-surface-2 px-3 py-2 text-xs leading-5 text-status-danger"
        >
          {error}
        </div>
      ) : null}

      {attempts.length > 0 ? (
        <div
          className="flex flex-col gap-1.5 rounded-opt-md bg-surface-2 px-3 py-2.5"
          data-testid="host-setup-attempts"
        >
          <p className="gab-eyebrow">线路探测结果</p>
          {attempts.map((attempt, index) => (
            <div
              key={`${attempt.url}-${index}`}
              className="flex items-center gap-2"
            >
              <GabInlineTag
                tone={attempt.ok ? "success" : "neutral"}
                className="w-16 shrink-0"
              >
                {routeLabel(attempt.route)}
              </GabInlineTag>
              <span
                className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-secondary"
                title={attempt.url}
              >
                {attempt.url}
              </span>
              <GabStatusText
                tone={attemptTone(attempt)}
                title={attempt.error}
                className="shrink-0"
              >
                {attempt.ok
                  ? `已连接${typeof attempt.latencyMs === "number" ? ` · ${attempt.latencyMs}ms` : ""}`
                  : `${attemptReasonLabel(attempt.reason)}${typeof attempt.latencyMs === "number" ? ` · ${attempt.latencyMs}ms` : ""}`}
              </GabStatusText>
            </div>
          ))}
        </div>
      ) : null}

      {currentBaseUrl ? (
        <p className="optical-tabular truncate px-1 font-mono text-[10px] text-ink-muted">
          当前接入：{currentBaseUrl}
        </p>
      ) : null}

      {onCancel ? (
        <GabButton
          variant="ghost"
          size="md"
          className="w-full"
          disabled={working}
          onClick={onCancel}
        >
          取消
        </GabButton>
      ) : null}
    </div>
  );
}

export default HostSetupView;
