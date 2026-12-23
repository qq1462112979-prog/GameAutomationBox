import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  QrCode,
  RefreshCw,
  RotateCw,
  Save,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import {
  ApiError,
  allowRemoteFirewall,
  apiGet,
  createRemotePairingQr,
  generateRemotePin,
  getRemoteInfo,
  logoutRemote,
  openExternalUrl,
  restartRemoteServer,
  saveRemoteConfig,
} from "../../api/client.js";
import type {
  RemoteConfigPayload,
  RemoteEndpointItem,
  RemoteInfoResponse,
  RemotePairingQrResponse,
} from "../../api/types.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `${fallback} (${error.status}): ${error.message}`
      : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

interface SettingSwitchRowProps {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

function SettingSwitchRow({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: SettingSwitchRowProps) {
  const labelId = useId();
  return (
    <div className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p id={labelId} className="text-xs font-medium text-ink-primary">
          {label}
        </p>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

/**
 * Phase 2C Remote Portal panel: LAN / mobile PWA pairing, PIN security,
 * firewall allow-listing and backend server restart controls.
 */
export function RemotePortalTab() {
  const toast = useGabToast();
  const { refreshState } = useGabStore();
  const statusTitleId = useId();
  const configTitleId = useId();
  const qrTitleId = useId();
  const pinInputId = useId();
  const ttlInputId = useId();
  const customUrlInputId = useId();

  const [info, setInfo] = useState<RemoteInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [requirePin, setRequirePin] = useState(true);
  const [pinCode, setPinCode] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [ttlDraft, setTtlDraft] = useState("168");
  const [customUrl, setCustomUrl] = useState("");

  const [saving, setSaving] = useState(false);
  const [generatingPin, setGeneratingPin] = useState(false);
  const [allowingFirewall, setAllowingFirewall] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [selectedEndpointId, setSelectedEndpointId] = useState("");
  const [withPairingCode, setWithPairingCode] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrResult, setQrResult] = useState<RemotePairingQrResponse | null>(null);
  const [qrRemaining, setQrRemaining] = useState(0);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const qrSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const applyInfo = useCallback((next: RemoteInfoResponse) => {
    setInfo(next);
    setEnabled(Boolean(next.enabled));
    setRequirePin(Boolean(next.require_pin));
    setPinCode(next.pin_code ?? "");
    setTtlDraft(String(next.token_ttl_hours ?? 168));
    setCustomUrl(next.custom_remote_url ?? "");
    const endpoints = next.endpoints ?? [];
    setSelectedEndpointId((prev) => {
      if (prev && endpoints.some((endpoint) => endpoint.id === prev)) {
        return prev;
      }
      return endpoints[0]?.id ?? "";
    });
  }, []);

  const loadInfo = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++requestSeqRef.current;
      if (!options?.silent) setLoading(true);
      setLoadError(null);
      try {
        const res = await getRemoteInfo();
        if (seq !== requestSeqRef.current) return;
        if (res && typeof res === "object") {
          applyInfo(res);
        }
      } catch (error) {
        if (seq !== requestSeqRef.current) return;
        setLoadError(describeError(error, "远程访问信息加载失败"));
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [applyInfo]
  );

  useEffect(() => {
    void loadInfo();
    return () => {
      requestSeqRef.current += 1;
      qrSeqRef.current += 1;
    };
  }, [loadInfo]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const qrRemainingActive = qrRemaining > 0;
  useEffect(() => {
    if (!qrRemainingActive) return;
    const timer = window.setInterval(() => {
      setQrRemaining((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [qrRemainingActive]);

  const isLocal = info?.is_local === true;
  const endpoints = useMemo<readonly RemoteEndpointItem[]>(
    () => info?.endpoints ?? [],
    [info]
  );
  const endpointOptions = useMemo<readonly OpticalSelectOption<string>[]>(
    () => endpoints.map((endpoint) => ({ value: endpoint.id, label: endpoint.label })),
    [endpoints]
  );
  const selectedEndpoint: RemoteEndpointItem | null =
    endpoints.find((endpoint) => endpoint.id === selectedEndpointId) ??
    endpoints[0] ??
    null;

  const listenAddress = info
    ? `${info.runtime_listen_host ?? "—"}:${info.runtime_port ?? "—"}`
    : "—";
  const firewallAllowed = info?.firewall?.allowed === true;
  const qrSrc = qrResult?.svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrResult.svg)}`
    : null;

  const handleCopy = useCallback(
    async (key: string, text: string, label: string) => {
      if (!text) return;
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error("当前环境不支持剪贴板写入");
        }
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey(null);
          copyTimerRef.current = null;
        }, 1800);
      } catch (error) {
        toast({
          type: "error",
          title: `${label}复制失败`,
          description: describeError(error, "剪贴板不可用"),
        });
      }
    },
    [toast]
  );

  const handleSave = useCallback(async () => {
    if (!isLocal || saving) return;
    const parsedTtl = Number.parseInt(ttlDraft.trim(), 10);
    const ttl = Number.isFinite(parsedTtl)
      ? Math.min(8760, Math.max(1, parsedTtl))
      : 168;
    const payload: RemoteConfigPayload = {
      enabled,
      require_pin: requirePin,
      pin_code: pinCode.trim(),
      custom_remote_url: customUrl.trim(),
      token_ttl_hours: ttl,
    };
    setSaving(true);
    try {
      const res = await saveRemoteConfig(payload);
      if (res.success === false) {
        toast({
          type: "error",
          title: "保存远程配置失败",
          description: res.error || "后端返回失败",
        });
        return;
      }
      const merged: RemoteInfoResponse = info ? { ...info, ...res } : res;
      applyInfo(merged);
      toast({
        type: "success",
        title: "远程访问配置已保存",
        description: merged.needs_restart
          ? "监听地址已变更，请重启后端服务使新监听生效"
          : undefined,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "保存远程配置失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setSaving(false);
    }
  }, [
    applyInfo,
    customUrl,
    enabled,
    info,
    isLocal,
    pinCode,
    requirePin,
    saving,
    toast,
    ttlDraft,
  ]);

  const handleGeneratePin = useCallback(async () => {
    if (!isLocal || generatingPin) return;
    setGeneratingPin(true);
    try {
      const res = await generateRemotePin();
      if (res.success === false) {
        toast({
          type: "error",
          title: "生成 PIN 码失败",
          description: res.error || "后端返回失败",
        });
        return;
      }
      setInfo((prev) => (prev ? { ...prev, ...res } : res));
      setPinCode(res.pin_code ?? "");
      toast({
        type: "success",
        title: "已生成新的 6 位 PIN 码",
        description: "新 PIN 已保存并立即生效",
      });
    } catch (error) {
      toast({
        type: "error",
        title: "生成 PIN 码失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setGeneratingPin(false);
    }
  }, [generatingPin, isLocal, toast]);

  const handleAllowFirewall = useCallback(async () => {
    if (!isLocal || allowingFirewall) return;
    setAllowingFirewall(true);
    try {
      const res = await allowRemoteFirewall();
      if (res.success === false) {
        toast({
          type: "error",
          title: "放行 Windows 防火墙失败",
          description: res.error || res.message || "后端返回失败",
        });
        return;
      }
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              firewall: {
                ...prev.firewall,
                allowed: true,
                message: res.message || prev.firewall?.message,
              },
            }
          : prev
      );
      toast({
        type: "success",
        title: "已放行 Windows 防火墙",
        description: res.message || "已为当前监听端口添加入站放行规则",
      });
    } catch (error) {
      toast({
        type: "error",
        title: "放行 Windows 防火墙失败",
        description: describeError(error, "请确认以管理员身份运行 GAB"),
      });
    } finally {
      setAllowingFirewall(false);
    }
  }, [allowingFirewall, isLocal, toast]);

  const performRestart = useCallback(async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const res = await restartRemoteServer();
      if (res.success === false) {
        toast({
          type: "error",
          title: "重启后端服务失败",
          description: res.error || res.message || "后端返回失败",
        });
        return;
      }
      toast({
        type: "success",
        title: "后端服务正在重启",
        description: res.message || "服务将在 1~2 秒内自动恢复连接",
      });
      // Poll /api/state until the backend comes back online (remote_portal.js parity).
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 750);
        });
        try {
          await apiGet<unknown>("/api/state");
          if (typeof refreshState === "function") {
            await refreshState();
          }
          await loadInfo({ silent: true });
          toast({
            type: "success",
            title: "监听服务已重启并生效",
            description: "已重新连接 GAB 后台服务",
          });
          return;
        } catch {
          // Backend still restarting; retry on next tick.
        }
      }
      toast({
        type: "warning",
        title: "等待后端恢复超时",
        description: "请稍后手动刷新页面确认服务状态",
      });
    } catch (error) {
      toast({
        type: "error",
        title: "重启后端服务失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setRestarting(false);
    }
  }, [loadInfo, refreshState, restarting, toast]);

  const handleConfirmRestart = useCallback(async () => {
    await performRestart();
    setRestartConfirmOpen(false);
  }, [performRestart]);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const res = await logoutRemote();
      if (res.success === false) {
        toast({
          type: "error",
          title: "退出远程登录失败",
          description: res.error || res.message || "请稍后重试",
        });
        return;
      }
      toast({
        type: "success",
        title: "已退出远程登录",
        description: "请重新扫码或输入访问 PIN 解锁控制台",
      });
    } catch (error) {
      toast({
        type: "error",
        title: "退出远程登录失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, toast]);

  const handleGenerateQr = useCallback(async () => {
    if (!selectedEndpoint) return;
    const seq = ++qrSeqRef.current;
    setQrBusy(true);
    setQrError(null);
    setQrResult(null);
    setQrRemaining(0);
    try {
      const res = await createRemotePairingQr({
        base_url: selectedEndpoint.base_url,
        with_pairing_code: isLocal && withPairingCode,
      });
      if (seq !== qrSeqRef.current) return;
      if (!res || typeof res !== "object") return;
      if (res.success === false) {
        setQrError(res.error || "生成配对二维码失败");
        return;
      }
      setQrResult(res);
      setQrRemaining(typeof res.ttl_seconds === "number" ? res.ttl_seconds : 0);
    } catch (error) {
      if (seq !== qrSeqRef.current) return;
      setQrError(describeError(error, "生成配对二维码失败"));
    } finally {
      if (seq === qrSeqRef.current) setQrBusy(false);
    }
  }, [isLocal, selectedEndpoint, withPairingCode]);

  // Auto-refresh QR whenever the selected endpoint, runtime port, or auth/PIN
  // related toggles change (matching refreshSelectedRemoteQr).
  const qrAutoKey = selectedEndpoint
    ? [
        selectedEndpoint.id,
        selectedEndpoint.base_url,
        String(info?.runtime_port ?? ""),
        enabled ? "1" : "0",
        requirePin ? "1" : "0",
        isLocal && withPairingCode ? "1" : "0",
      ].join("|")
    : "";

  useEffect(() => {
    if (!qrAutoKey || !selectedEndpoint) return;
    void handleGenerateQr();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrAutoKey]);

  const mobileTargetUrl = selectedEndpoint
    ? selectedEndpoint.mobile_url ||
      `${selectedEndpoint.base_url.replace(/\/+$/, "")}/m`
    : "";

  const handleCopyMobileUrl = useCallback(async () => {
    if (!mobileTargetUrl) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("当前环境不支持剪贴板写入");
      }
      await navigator.clipboard.writeText(mobileTargetUrl);
      toast({
        type: "success",
        title: "已复制手机端访问链接",
        description: mobileTargetUrl,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "复制移动访问地址失败",
        description: describeError(error, "剪贴板不可用"),
      });
    }
  }, [mobileTargetUrl, toast]);

  const handlePreviewMobile = useCallback(async () => {
    const port = info?.runtime_port || 8765;
    const url = `http://127.0.0.1:${port}/m`;
    const opened = window.open(url, "_blank", "width=430,height=860");
    if (opened) return;
    try {
      const res = await openExternalUrl(url);
      if (res && res.success === false) {
        toast({
          type: "error",
          title: "打开本机移动端预览失败",
          description: res.error || "无法唤起系统默认浏览器",
        });
      }
    } catch (error) {
      toast({
        type: "error",
        title: "打开本机移动端预览失败",
        description: describeError(error, "无法唤起系统默认浏览器"),
      });
    }
  }, [info?.runtime_port, toast]);

  return (
    <div className="flex flex-col gap-4">
      {/* Top status banner */}
      <section
        className="rounded-2xl bg-surface-1 p-5"
        aria-labelledby={statusTitleId}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="gab-eyebrow">Remote Portal</p>
            <h2
              id={statusTitleId}
              className="mt-1 text-sm font-semibold text-ink-primary"
            >
              远程访问与移动端配对
            </h2>
            <p className="mt-1 text-[11px] leading-4 text-ink-muted">
              局域网监听、PIN 安全、防火墙放行与后端重启
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void loadInfo();
            }}
            disabled={loading}
            className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
            刷新状态
          </button>
        </div>

        {loadError ? (
          <p
            className="mt-4 rounded-xl bg-surface-2 p-4 text-xs leading-5 text-status-danger"
            role="alert"
          >
            {loadError}
          </p>
        ) : null}

        {!info && loading ? (
          <div className="mt-4 rounded-xl bg-surface-2 p-4 text-xs text-ink-muted">
            正在读取远程访问状态…
          </div>
        ) : null}

        {info ? (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="min-w-0 rounded-xl bg-surface-2 p-4">
                <p className="gab-eyebrow">监听地址</p>
                <p className="optical-tabular mt-1.5 truncate font-mono text-sm text-ink-primary">
                  {listenAddress}
                </p>
                <p className="mt-1 text-[11px] text-ink-subtle">
                  {info.enabled
                    ? "局域网监听已启用 (0.0.0.0)"
                    : "仅本机监听 (127.0.0.1)"}
                </p>
              </div>

              <div className="min-w-0 rounded-xl bg-surface-2 p-4">
                <p className="gab-eyebrow">会话身份</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full bg-surface-3 px-2.5 py-1 text-[11px] font-medium ${
                      isLocal ? "text-ink-primary" : "text-status-info"
                    }`.trim()}
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        isLocal ? "bg-status-success" : "bg-status-info"
                      }`.trim()}
                      aria-hidden="true"
                    />
                    {isLocal ? "本机管理员会话" : "远程已鉴权会话"}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-ink-subtle">
                  {info.is_admin ? "本机具备管理员权限" : "本机未以管理员身份运行"}
                </p>
              </div>

              <div className="min-w-0 rounded-xl bg-surface-2 p-4">
                <p className="gab-eyebrow">Windows 防火墙</p>
                <div className="mt-1.5">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full bg-surface-3 px-2.5 py-1 text-[11px] font-medium ${
                      firewallAllowed
                        ? "text-status-success"
                        : "text-status-warning"
                    }`.trim()}
                    title={info.firewall?.message || undefined}
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        firewallAllowed
                          ? "bg-status-success"
                          : "bg-status-warning"
                      }`.trim()}
                      aria-hidden="true"
                    />
                    {firewallAllowed ? "防火墙已放行" : "防火墙未放行"}
                  </span>
                </div>
                <p
                  className="mt-1 truncate text-[11px] text-ink-subtle"
                  title={info.firewall?.message || undefined}
                >
                  {info.firewall?.message ||
                    (firewallAllowed
                      ? "入站规则已就绪"
                      : "可能需要放行当前监听端口")}
                </p>
              </div>
            </div>

            {info.needs_restart ? (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-status-warning/10 p-4"
                role="alert"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <TriangleAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-status-warning">
                      监听配置已变更，当前后端仍在旧地址监听
                    </p>
                    <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                      重启后端服务后，新的监听地址才会生效。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void performRestart();
                  }}
                  disabled={restarting}
                  className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  立即重启服务使监听生效
                </button>
              </div>
            ) : null}

            {!info.is_local ? (
              <div
                className="rounded-xl bg-surface-2 p-4"
                role="status"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 text-xs leading-5 text-status-warning">
                    安全红线：远程会话仅可查看连接状态或退出登录，修改远程配置须在本机执行
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      void handleLogout();
                    }}
                    disabled={loggingOut}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    退出远程登录
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Configuration card */}
      <section
        className="rounded-2xl bg-surface-1 p-5"
        aria-labelledby={configTitleId}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="gab-eyebrow">Configuration</p>
            <h2
              id={configTitleId}
              className="mt-1 text-sm font-semibold text-ink-primary"
            >
              远程访问与 PIN 安全配置
            </h2>
          </div>
          {!isLocal ? (
            <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[10px] text-ink-muted">
              仅本机可编辑
            </span>
          ) : null}
        </div>

        <div className="mt-4 space-y-3">
          <div className="rounded-xl bg-surface-2 p-4">
            <div className="divide-y divide-divider/60">
              <SettingSwitchRow
                label="启用局域网 / 远程控制台监听"
                description="开启后后端绑定 0.0.0.0，允许局域网与手机浏览器访问 /m 移动端控制台。"
                checked={enabled}
                disabled={!isLocal}
                onChange={setEnabled}
              />
              <SettingSwitchRow
                label="强制访问 PIN 码鉴权"
                description="开启后，非本机来源访问控制台与 API 均须输入访问 PIN 码。"
                checked={requirePin}
                disabled={!isLocal}
                onChange={setRequirePin}
              />
            </div>
          </div>

          <div className="rounded-xl bg-surface-2 p-4">
            <label
              htmlFor={pinInputId}
              className="block text-[11px] font-medium text-ink-muted"
            >
              访问 PIN 码
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <div
                className={`optical-prism prism-focus-within flex min-w-[200px] flex-1 items-center gap-1 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover ${
                  !isLocal ? "opacity-60" : ""
                }`.trim()}
              >
                <input
                  id={pinInputId}
                  type={showPin ? "text" : "password"}
                  value={pinCode}
                  onChange={(event) => setPinCode(event.target.value)}
                  disabled={!isLocal}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="请输入或随机生成 PIN"
                  className="optical-tabular min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-mono text-xs tracking-[0.15em] text-ink-primary outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-subtle disabled:cursor-not-allowed"
                />
                <button
                  type="button"
                  aria-label={showPin ? "隐藏 PIN 码" : "显示 PIN 码"}
                  title={showPin ? "隐藏 PIN 码" : "显示 PIN 码"}
                  onClick={() => setShowPin((prev) => !prev)}
                  disabled={!isLocal}
                  className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {showPin ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label="复制 PIN 码"
                  title="复制 PIN 码"
                  onClick={() => {
                    void handleCopy("pin", pinCode, "PIN 码");
                  }}
                  disabled={!pinCode}
                  className="optical-btn-ghost mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {copiedKey === "pin" ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  void handleGeneratePin();
                }}
                disabled={!isLocal || generatingPin}
                className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                随机生成 6 位 PIN
              </button>
            </div>
            <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
              口令长度需为 4~16 位字符；开启 PIN 鉴权后，非本机来源访问均须输入此口令。随机生成的 PIN 会立即保存并生效。
            </p>
          </div>

          <div className="rounded-xl bg-surface-2 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label
                  htmlFor={ttlInputId}
                  className="block text-[11px] font-medium text-ink-muted"
                >
                  令牌有效期（小时）
                </label>
                <div
                  className={`optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover ${
                    !isLocal ? "opacity-60" : ""
                  }`.trim()}
                >
                  <input
                    id={ttlInputId}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={8760}
                    step={1}
                    value={ttlDraft}
                    onChange={(event) => setTtlDraft(event.target.value)}
                    disabled={!isLocal}
                    className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor={customUrlInputId}
                  className="block text-[11px] font-medium text-ink-muted"
                >
                  自定义远程地址（选填）
                </label>
                <div
                  className={`optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover ${
                    !isLocal ? "opacity-60" : ""
                  }`.trim()}
                >
                  <input
                    id={customUrlInputId}
                    type="text"
                    value={customUrl}
                    onChange={(event) => setCustomUrl(event.target.value)}
                    disabled={!isLocal}
                    placeholder="https://gab.example.com"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed"
                  />
                </div>
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-4 text-ink-muted">
              令牌有效期默认 168 小时；自定义远程地址用于反向代理 / Tailscale / FRP 等外部入口。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 p-4">
            <button
              type="button"
              onClick={() => {
                void handleSave();
              }}
              disabled={!isLocal || saving}
              className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              保存远程配置
            </button>

            {isLocal ? (
              <button
                type="button"
                onClick={() => {
                  void handleAllowFirewall();
                }}
                disabled={allowingFirewall}
                className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                放行 Windows 防火墙
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setRestartConfirmOpen(true)}
              disabled={!isLocal || restarting}
              className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              重启后端服务
            </button>
          </div>
        </div>
      </section>

      {/* Mobile PWA pairing & QR card */}
      <section
        className="rounded-2xl bg-surface-1 p-5"
        aria-labelledby={qrTitleId}
      >
        <div className="min-w-0">
          <p className="gab-eyebrow">Mobile PWA Pairing</p>
          <h2
            id={qrTitleId}
            className="mt-1 text-sm font-semibold text-ink-primary"
          >
            移动端 PWA 扫码配对
          </h2>
          <p className="mt-1 text-[11px] leading-4 text-ink-muted">
            选择手机可访问的接入地址，生成扫码直达移动端控制台的二维码。
          </p>
        </div>

        <div className="mt-4 space-y-3">
          <div className="rounded-xl bg-surface-2 p-4">
            <p className="text-[11px] font-medium text-ink-muted">
              配对目标接入地址
            </p>
            {endpointOptions.length > 0 ? (
              <>
                <OpticalSelect
                  options={endpointOptions}
                  value={selectedEndpointId}
                  onChange={setSelectedEndpointId}
                  ariaLabel="配对目标接入地址"
                  placeholder="请选择接入地址"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
                {selectedEndpoint ? (
                  <div className="mt-2 grid grid-cols-1 gap-1 font-mono text-[10px] leading-4 text-ink-subtle sm:grid-cols-2">
                    <p className="break-all">
                      <span className="text-ink-muted">base_url</span>{" "}
                      <span className="text-ink-secondary">
                        {selectedEndpoint.base_url}
                      </span>
                    </p>
                    <p className="break-all">
                      <span className="text-ink-muted">mobile_url</span>{" "}
                      <span className="text-ink-secondary">
                        {selectedEndpoint.mobile_url}
                      </span>
                    </p>
                  </div>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyMobileUrl();
                    }}
                    disabled={!mobileTargetUrl}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    复制移动访问地址
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handlePreviewMobile();
                    }}
                    className="optical-btn-ghost inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    本机预览移动端 (/m)
                  </button>
                </div>
              </>
            ) : (
              <p className="mt-1.5 text-xs text-ink-muted">
                {loading ? "正在探测可用接入地址…" : "暂无可用的接入地址"}
              </p>
            )}
          </div>

          <div className="rounded-xl bg-surface-2 p-4">
            <SettingSwitchRow
              label="附带 5 分钟一次性免输 PIN 配对码"
              description="仅本机可生成；手机扫码后 5 分钟内自动完成登录，过期或使用一次即失效。"
              checked={withPairingCode}
              disabled={!isLocal}
              onChange={setWithPairingCode}
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void handleGenerateQr();
                }}
                disabled={qrBusy || !selectedEndpoint}
                className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                生成配对二维码
              </button>
              {qrError ? (
                <p
                  className="min-w-0 text-[11px] leading-4 text-status-danger"
                  role="alert"
                >
                  {qrError}
                </p>
              ) : null}
            </div>

            <OpticalCollapse open={Boolean(qrResult)}>
              <div className="pt-3">
                {qrResult ? (
                  <div className="flex flex-col gap-4 border-t border-divider/60 pt-3 sm:flex-row sm:items-start">
                    {qrSrc ? (
                      <div className="inline-flex shrink-0 rounded-xl bg-white p-3">
                        <img
                          src={qrSrc}
                          alt="移动端配对二维码"
                          width={220}
                          height={220}
                          className="block h-[220px] w-[220px] max-w-full"
                        />
                      </div>
                    ) : null}
                    <div className="min-w-0 flex-1 rounded-xl bg-surface-2 p-4">
                      <p className="gab-eyebrow">Pairing URL</p>
                      <p className="mt-1.5 break-all font-mono text-[11px] leading-4 text-ink-secondary">
                        {qrResult.url || "—"}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            void handleCopy(
                              "pairing-url",
                              qrResult.url ?? "",
                              "配对链接"
                            );
                          }}
                          disabled={!qrResult.url}
                          aria-label="复制配对链接"
                          className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {copiedKey === "pairing-url" ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          复制配对链接
                        </button>
                        <span
                          className="optical-tabular rounded-full bg-surface-3 px-2.5 py-1 font-mono text-[10px] text-ink-secondary"
                          title="一次性配对码有效期"
                        >
                          {qrRemaining}s
                        </span>
                        {(qrResult.ttl_seconds ?? 0) > 0 && qrRemaining === 0 ? (
                          <span className="text-[11px] text-status-warning">
                            配对码已过期，请重新生成
                          </span>
                        ) : null}
                      </div>
                      {(qrResult.ttl_seconds ?? 0) > 0 ? (
                        <p className="mt-2 text-[11px] leading-4 text-ink-muted">
                          一次性免输 PIN 配对码将在倒计时结束后失效。
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </OpticalCollapse>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={restartConfirmOpen}
        title="重启后端服务？"
        description="重启将短暂中断当前连接，使新的监听地址与远程访问配置立即生效。"
        details={[
          `当前监听：${listenAddress}`,
          "运行中的工具任务不受影响，页面将在 1~2 秒内自动恢复连接。",
        ]}
        confirmLabel="立即重启"
        tone="warning"
        busy={restarting}
        onConfirm={() => {
          void handleConfirmRestart();
        }}
        onCancel={() => {
          if (!restarting) setRestartConfirmOpen(false);
        }}
      />
    </div>
  );
}

export default RemotePortalTab;
