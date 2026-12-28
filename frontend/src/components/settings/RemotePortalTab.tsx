import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import {
  allowRemoteFirewall,
  createRemotePairingQr,
  generateRemotePin,
  getRemoteInfo,
  logoutRemote,
  saveRemoteConfig,
} from "../../api/client.js";
import type {
  RemoteConfigPayload,
  RemoteEndpointItem,
  RemoteInfoResponse,
  RemotePairingQrResponse,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { useBackendRestart } from "../../hooks/useBackendRestart.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { configStore, runtimeStore } from "../../store/index.js";
import { AutoSaveStatusIndicator } from "../tools/AutoSaveStatus.js";
import { useConfirm, useToast } from "../overlay/index.js";
import {
  InlinePairGrid,
  InlineSettingRow,
  InlineSwitchField,
  SectionGroup,
  describeError,
  openExternalUrl,
  type SettingPresetOption,
} from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, OpticalInput } from "../ui/index.js";

/**
 * Remote Portal & Mobile PWA pairing tab:
 * - Never fires QR/pairing API calls on unsaved draft edits.
 * - Properly handles TTL expiry (no bogus `0s` badge when TTL is absent or expired).
 * - Immediately synchronizes `configStore` and `runtimeStore` after mutations/logout.
 */
const REMOTE_TTL_PRESETS: readonly SettingPresetOption[] = [
  { value: 24, label: "24h" },
  { value: 168, label: "7天" },
  { value: 720, label: "30天" },
];

export function RemotePortalTab() {
  const confirm = useConfirm();
  const toast = useToast();
  const pinInputId = useId();
  const ttlInputId = useId();
  const customUrlInputId = useId();

  const [info, setInfo] = useState<RemoteInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Local editable draft state (decoupled from saved `info` so edits never trigger QR calls)
  const [enabled, setEnabled] = useState(false);
  const [requirePin, setRequirePin] = useState(true);
  const [pinCode, setPinCode] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [ttlDraft, setTtlDraft] = useState("168");
  const [customUrl, setCustomUrl] = useState("");

  const [generatingPin, setGeneratingPin] = useState(false);
  const [allowingFirewall, setAllowingFirewall] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [selectedEndpointId, setSelectedEndpointId] = useState("");
  const [withPairingCode, setWithPairingCode] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrResult, setQrResult] = useState<RemotePairingQrResponse | null>(null);
  const [qrRemaining, setQrRemaining] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const qrSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const formRef = useRef({
    enabled: false,
    requirePin: true,
    pinCode: "",
    ttlDraft: "168",
    customUrl: "",
  });
  formRef.current = { enabled, requirePin, pinCode, ttlDraft, customUrl };
  const infoRef = useRef<RemoteInfoResponse | null>(null);
  infoRef.current = info;

  const applyInfo = useCallback((next: RemoteInfoResponse) => {
    infoRef.current = next;
    setInfo(next);
    runtimeStore.setRemoteStatus(next);
    const nextFields = {
      enabled: Boolean(next.enabled),
      requirePin: Boolean(next.require_pin),
      pinCode: next.pin_code ?? "",
      ttlDraft: String(next.token_ttl_hours ?? 168),
      customUrl: next.custom_remote_url ?? "",
    };
    formRef.current = nextFields;
    setEnabled(nextFields.enabled);
    setRequirePin(nextFields.requirePin);
    setPinCode(nextFields.pinCode);
    setTtlDraft(nextFields.ttlDraft);
    setCustomUrl(nextFields.customUrl);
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

  // Countdown timer: only runs while `qrRemaining` is strictly positive, clears immediately at 0.
  const qrCountdownRunning = qrRemaining !== null && qrRemaining > 0;
  useEffect(() => {
    if (!qrCountdownRunning) return;
    const timer = window.setInterval(() => {
      setQrRemaining((prev) => {
        if (prev === null || prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [qrCountdownRunning]);

  const { restarting, attempt, restart } = useBackendRestart({
    onReady: async () => {
      await Promise.all([
        configStore.refreshConfig().catch(() => null),
        loadInfo({ silent: true }),
      ]);
      toast.push({
        tone: "success",
        title: "监听服务已重启并生效",
        description: "已重新连接 GAB 后台服务。",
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
        title: "重启后端服务失败",
        description: describeError(err, "请稍后重试"),
      });
    },
  });

  const isLocal = info?.is_local === true;
  const endpoints = useMemo<readonly RemoteEndpointItem[]>(
    () => info?.endpoints ?? [],
    [info]
  );
  const endpointOptions = useMemo<readonly OpticalSelectOption<string>[]>(
    () =>
      endpoints.map((endpoint) => ({
        value: endpoint.id,
        label: endpoint.label,
      })),
    [endpoints]
  );
  const selectedEndpoint: RemoteEndpointItem | null =
    endpoints.find((endpoint) => endpoint.id === selectedEndpointId) ??
    endpoints[0] ??
    null;

  const pinValidationError = useMemo(() => {
    const trimmed = pinCode.trim();
    if (trimmed && (trimmed.length < 4 || trimmed.length > 16)) {
      return "访问 PIN 码需 4–16 位字符，补全后将自动保存";
    }
    return null;
  }, [pinCode]);

  const remoteOpSeqRef = useRef(0);

  const listenAddress = info
    ? `${info.runtime_listen_host ?? "—"}:${info.runtime_port ?? "—"}`
    : "—";
  const firewallAllowed = info?.firewall?.allowed === true;
  const qrSrc = qrResult?.svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrResult.svg)}`
    : null;
  const qrHasTtl =
    typeof qrResult?.ttl_seconds === "number" && qrResult.ttl_seconds > 0;
  const qrExpired = qrHasTtl && qrRemaining === 0;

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
        toast.push({
          tone: "error",
          title: `${label}复制失败`,
          description: describeError(error, "剪贴板不可用"),
        });
      }
    },
    [toast]
  );

  const handleGenerateQr = useCallback(
    async (overrideWithPairingCode?: boolean) => {
      if (!selectedEndpoint) return;
      const seq = ++qrSeqRef.current;
      const usePairingCode =
        isLocal && (overrideWithPairingCode ?? withPairingCode);
      setQrBusy(true);
      setQrError(null);
      setQrResult(null);
      setQrRemaining(null);
      try {
        const res = await createRemotePairingQr({
          base_url: selectedEndpoint.base_url,
          with_pairing_code: usePairingCode,
        });
        if (seq !== qrSeqRef.current) return;
        if (!res || typeof res !== "object") return;
        if (res.success === false) {
          setQrError(res.error || "生成配对二维码失败");
          return;
        }
        setQrResult(res);
        const ttl =
          typeof res.ttl_seconds === "number" && res.ttl_seconds > 0
            ? Math.floor(res.ttl_seconds)
            : null;
        setQrRemaining(ttl);
      } catch (error) {
        if (seq !== qrSeqRef.current) return;
        setQrError(describeError(error, "生成配对二维码失败"));
      } finally {
        if (seq === qrSeqRef.current) setQrBusy(false);
      }
    },
    [isLocal, selectedEndpoint, withPairingCode]
  );

  // Only auto-generate a plain QR when SAVED remote config is active (`info.enabled === true`)
  // and the selected endpoint/saved runtime port changes. NEVER fires on unsaved draft edits
  // and NEVER burns single-use pairing codes automatically.
  const savedActiveQrKey =
    info?.enabled && selectedEndpoint
      ? [
          selectedEndpoint.id,
          selectedEndpoint.base_url,
          String(info.runtime_port ?? ""),
        ].join("|")
      : "";

  useEffect(() => {
    if (!savedActiveQrKey || !selectedEndpoint) return;
    void handleGenerateQr(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedActiveQrKey]);

  const {
    schedule: scheduleRemoteSave,
    flush: flushRemoteSave,
    cancel: cancelRemoteSave,
    clearStatus: clearRemoteSaveStatus,
    status: saveStatus,
    errorMessage: saveError,
  } = useAutoSave<{
    enabled: boolean;
    requirePin: boolean;
    pinCode: string;
    ttlDraft: string;
    customUrl: string;
  }>({
    save: async (values) => {
      const opSeq = ++remoteOpSeqRef.current;
      const parsedTtl = Number.parseInt(values.ttlDraft.trim(), 10);
      const ttl = Number.isFinite(parsedTtl)
        ? Math.min(8760, Math.max(1, parsedTtl))
        : 168;
      const payload: RemoteConfigPayload = {
        enabled: values.enabled,
        require_pin: values.requirePin,
        pin_code: values.pinCode.trim(),
        custom_remote_url: values.customUrl.trim(),
        token_ttl_hours: ttl,
      };
      const res = await saveRemoteConfig(payload);
      if (res.success === false) {
        throw new Error(res.error || "后端返回失败");
      }
      if (opSeq !== remoteOpSeqRef.current) return;
      const currentInfo = infoRef.current;
      const merged: RemoteInfoResponse = currentInfo
        ? { ...currentInfo, ...res }
        : res;
      applyInfo(merged);
      await configStore.refreshConfig().catch(() => null);
    },
    debounceMs: 450,
    rollbackOnValidationError: false,
    validate: (values) => {
      const pin = values.pinCode.trim();
      if (pin && (pin.length < 4 || pin.length > 16)) {
        return "访问 PIN 码长度需为 4~16 位字符";
      }
      const rawTtl = values.ttlDraft.trim();
      if (rawTtl) {
        const parsed = Number.parseInt(rawTtl, 10);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 8760) {
          return "令牌有效期需为 1~8760 小时";
        }
      }
      return null;
    },
    onRollback: () => {
      const saved = infoRef.current;
      const restored = {
        enabled: Boolean(saved?.enabled),
        requirePin: Boolean(saved?.require_pin),
        pinCode: saved?.pin_code ?? "",
        ttlDraft: String(saved?.token_ttl_hours ?? 168),
        customUrl: saved?.custom_remote_url ?? "",
      };
      formRef.current = restored;
      setEnabled(restored.enabled);
      setRequirePin(restored.requirePin);
      setPinCode(restored.pinCode);
      setTtlDraft(restored.ttlDraft);
      setCustomUrl(restored.customUrl);
    },
    onError: (error) => {
      toast.push({
        tone: "error",
        title: "保存远程配置失败",
        description: describeError(error, "请稍后重试"),
      });
    },
  });

  const commitFields = useCallback(
    (
      patch: Partial<{
        enabled: boolean;
        requirePin: boolean;
        pinCode: string;
        ttlDraft: string;
        customUrl: string;
      }>,
      immediate = false
    ) => {
      const next = { ...formRef.current, ...patch };
      formRef.current = next;
      setEnabled(next.enabled);
      setRequirePin(next.requirePin);
      setPinCode(next.pinCode);
      setTtlDraft(next.ttlDraft);
      setCustomUrl(next.customUrl);
      if (immediate) {
        void flushRemoteSave(next);
      } else {
        scheduleRemoteSave(next);
      }
    },
    [flushRemoteSave, scheduleRemoteSave]
  );

  const handleGeneratePin = useCallback(async () => {
    if (!isLocal || generatingPin) return;
    cancelRemoteSave();
    clearRemoteSaveStatus();
    const opSeq = ++remoteOpSeqRef.current;
    setGeneratingPin(true);
    try {
      const res = await generateRemotePin();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "生成 PIN 码失败",
          description: res.error || "后端返回失败",
        });
        return;
      }
      if (opSeq !== remoteOpSeqRef.current) return;
      const currentInfo = infoRef.current;
      const merged: RemoteInfoResponse = currentInfo
        ? { ...currentInfo, ...res }
        : res;
      infoRef.current = merged;
      setInfo(merged);
      runtimeStore.setRemoteStatus(merged);
      const nextPin = res.pin_code ?? "";
      formRef.current = { ...formRef.current, pinCode: nextPin };
      setPinCode(nextPin);
      await configStore.refreshConfig().catch(() => null);
      toast.push({
        tone: "success",
        title: "已生成新的 6 位 PIN 码",
        description: "新 PIN 已保存并立即生效。",
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "生成 PIN 码失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setGeneratingPin(false);
    }
  }, [cancelRemoteSave, clearRemoteSaveStatus, generatingPin, isLocal, toast]);

  const handleAllowFirewall = useCallback(async () => {
    if (!isLocal || allowingFirewall) return;
    setAllowingFirewall(true);
    try {
      const res = await allowRemoteFirewall();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "放行 Windows 防火墙失败",
          description: res.error || res.message || "后端返回失败",
        });
        return;
      }
      setInfo((prev) => {
        if (!prev) return prev;
        const next: RemoteInfoResponse = {
          ...prev,
          firewall: {
            ...prev.firewall,
            allowed: true,
            message: res.message || prev.firewall?.message,
          },
        };
        runtimeStore.setRemoteStatus(next);
        return next;
      });
      toast.push({
        tone: "success",
        title: "已放行 Windows 防火墙",
        description: res.message || "已为当前监听端口添加入站放行规则。",
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "放行 Windows 防火墙失败",
        description: describeError(error, "请确认以管理员身份运行 GAB"),
      });
    } finally {
      setAllowingFirewall(false);
    }
  }, [allowingFirewall, isLocal, toast]);

  const handleRequestRestart = useCallback(
    async (skipConfirm = false) => {
      if (restarting) return;
      if (!skipConfirm) {
        const confirmed = await confirm({
          title: "重启后端服务？",
          description: "重启将短暂中断连接并使新配置生效。",
          details: [
            `当前监听：${listenAddress}`,
            "运行中的工具任务不受影响，页面将在 1~2 秒内自动恢复连接。",
          ],
          confirmLabel: "立即重启",
          cancelLabel: "取消",
          tone: "primary",
        });
        if (!confirmed) return;
      }
      toast.push({
        tone: "info",
        title: "后端服务正在重启",
        description: "服务将在 1~2 秒内自动恢复连接…",
      });
      await restart();
    },
    [confirm, listenAddress, restart, restarting, toast]
  );

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const res = await logoutRemote();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "退出远程登录失败",
          description: res.error || res.message || "请稍后重试",
        });
        return;
      }
      // Immediately synchronize runtime & config stores after logout.
      runtimeStore.setRemoteStatus(null);
      runtimeStore.setAuthStatus({
        is_local: false,
        auth_required: true,
        authenticated: false,
        remote_enabled: Boolean(info?.enabled),
      });
      runtimeStore.setAuthRequired(true);
      setQrResult(null);
      setQrRemaining(null);
      void configStore.refreshConfig().catch(() => null);
      toast.push({
        tone: "success",
        title: "已退出远程登录",
        description: "请重新扫码或输入访问 PIN 解锁控制台。",
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "退出远程登录失败",
        description: describeError(error, "请稍后重试"),
      });
    } finally {
      setLoggingOut(false);
    }
  }, [info?.enabled, loggingOut, toast]);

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
      toast.push({
        tone: "success",
        title: "已复制手机端访问链接",
        description: mobileTargetUrl,
      });
    } catch (error) {
      toast.push({
        tone: "error",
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
      await openExternalUrl(url);
    } catch (error) {
      toast.push({
        tone: "error",
        title: "打开本机移动端预览失败",
        description: describeError(error, "无法唤起系统默认浏览器"),
      });
    }
  }, [info?.runtime_port, toast]);

  return (
    <div
      className="optical-section-scope flex flex-col gap-8"
      data-testid="remote-portal-tab"
    >
      {/* Top status overview */}
      <SectionGroup
        indexed
        title="远程访问与移动端配对"
        actions={
          <GabButton
            variant="tonal"
            size="md"
            onClick={() => void loadInfo()}
            disabled={loading}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
            刷新状态
          </GabButton>
        }
        bodyClassName="space-y-3"
      >
          {loadError ? (
            <p
              className="rounded-opt-lg bg-surface-1 p-4 text-xs leading-5 text-status-danger"
              role="alert"
            >
              {loadError}
            </p>
          ) : null}

          {!info && loading ? (
            <div className="rounded-opt-md bg-surface-2 p-4 text-xs text-ink-muted">
              正在读取远程访问状态…
            </div>
          ) : null}

          {info ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="min-w-0 rounded-opt-md bg-surface-2 p-4">
                  <p className="text-[11px] font-medium text-ink-muted">监听地址</p>
                  <p className="optical-tabular mt-1.5 truncate font-mono text-sm text-ink-primary">
                    {listenAddress}
                  </p>
                </div>

                <div className="min-w-0 rounded-opt-md bg-surface-2 p-4">
                  <p className="text-[11px] font-medium text-ink-muted">会话身份</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <GabBadge
                      size="sm"
                      dot
                      tone={isLocal ? "success" : "running"}
                    >
                      {isLocal ? "本机管理员会话" : "远程已鉴权会话"}
                    </GabBadge>
                  </div>
                </div>

                <div className="min-w-0 rounded-opt-md bg-surface-2 p-4">
                  <p className="text-[11px] font-medium text-ink-muted">
                    Windows 防火墙
                  </p>
                  <div className="mt-1.5">
                    <GabBadge
                      size="sm"
                      dot
                      tone={firewallAllowed ? "success" : "warning"}
                      title={info.firewall?.message || undefined}
                    >
                      {firewallAllowed ? "防火墙已放行" : "防火墙未放行"}
                    </GabBadge>
                  </div>
                </div>
              </div>

              {info.needs_restart ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-opt-md bg-surface-2 p-4"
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
                    </div>
                  </div>
                  <GabButton
                    variant="primary"
                    size="md"
                    onClick={() => void handleRequestRestart(true)}
                    disabled={restarting}
                  >
                    {restarting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    {restarting
                      ? attempt > 0
                        ? `重连中 (${attempt})…`
                        : "重启中…"
                      : "立即重启服务使监听生效"}
                  </GabButton>
                </div>
              ) : null}

              {!info.is_local ? (
                <div className="rounded-opt-md bg-surface-2 p-4" role="status">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="min-w-0 text-xs leading-5 text-status-warning">
                      安全红线：远程会话仅可查看连接状态或退出登录，修改远程配置须在本机执行
                    </p>
                    <GabButton
                      variant="tonal"
                      size="md"
                      onClick={() => void handleLogout()}
                      disabled={loggingOut}
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      退出远程登录
                    </GabButton>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
      </SectionGroup>

      {/* Configuration section */}
      <SectionGroup
        indexed
        title="远程访问与 PIN 安全配置"
        divider
        actions={
          !isLocal ? (
            <GabBadge size="sm">仅本机可编辑</GabBadge>
          ) : (
            <AutoSaveStatusIndicator
              status={saveStatus}
              errorMessage={saveError}
            />
          )
        }
        bodyClassName="space-y-4"
      >
        <InlinePairGrid density="relaxed">
          <InlineSwitchField
            label="启用局域网 / 远程控制台监听"
            description="允许局域网或穿透设备访问（切换需重启后端）"
            checked={enabled}
            disabled={!isLocal}
            onChange={(next) => commitFields({ enabled: next }, true)}
          />

          <InlineSwitchField
            label="强制访问 PIN 码鉴权"
            description="非本机回环请求访问控制台或移动端必须验证 PIN"
            checked={requirePin}
            disabled={!isLocal}
            onChange={(next) => commitFields({ requirePin: next }, true)}
          />

          <InlineSettingRow
            label="访问 PIN 码"
            description={
              pinValidationError ? (
                <span className="text-status-warning" role="status">
                  {pinValidationError}
                </span>
              ) : (
                "用于局域网及移动端 PWA 登录校验"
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
                  onChange={(event) =>
                    commitFields({ pinCode: event.target.value })
                  }
                  disabled={!isLocal}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="请输入或随机生成 PIN"
                  wrapperClassName="w-40 sm:w-44"
                  className="optical-tabular font-mono text-xs tracking-[0.15em] placeholder:font-sans placeholder:tracking-normal"
                />
                <GabButton
                  variant="ghost"
                  size="md"
                  iconOnly
                  aria-label={showPin ? "隐藏 PIN 码" : "显示 PIN 码"}
                  title={showPin ? "隐藏 PIN 码" : "显示 PIN 码"}
                  onClick={() => setShowPin((prev) => !prev)}
                  disabled={!isLocal}
                >
                  {showPin ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </GabButton>
                <GabButton
                  variant="ghost"
                  size="md"
                  iconOnly
                  aria-label="复制 PIN 码"
                  title="复制 PIN 码"
                  onClick={() => void handleCopy("pin", pinCode, "PIN 码")}
                  disabled={!pinCode}
                >
                  {copiedKey === "pin" ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </GabButton>
                <GabButton
                  variant="tonal"
                  size="sm"
                  onClick={() => void handleGeneratePin()}
                  disabled={!isLocal || generatingPin}
                >
                  {generatingPin ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  随机生成
                </GabButton>
              </div>
            }
          />

          <InlineSettingRow
            label="令牌有效期"
            description="移动端配对或 PIN 登录后的凭据有效时长（1–8760 小时）"
            htmlFor={ttlInputId}
            disabled={!isLocal}
            className="md:col-span-2"
            control={
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <div className="flex items-center gap-1">
                  {REMOTE_TTL_PRESETS.map((preset) => {
                    const active = Number(ttlDraft) === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        disabled={!isLocal}
                        onClick={() =>
                          commitFields({ ttlDraft: String(preset.value) }, true)
                        }
                        className={[
                          "h-7 rounded-full px-2.5 gab-type-code transition-colors cursor-pointer disabled:cursor-not-allowed",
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
                  value={ttlDraft}
                  onChange={(event) =>
                    commitFields({ ttlDraft: event.target.value })
                  }
                  disabled={!isLocal}
                  wrapperClassName="w-24 shrink-0"
                  className="optical-tabular text-right font-mono text-xs"
                />
                <span className="gab-type-meta shrink-0">小时</span>
              </div>
            }
          />

          <InlineSettingRow
            label="自定义远程地址"
            description="使用反代域名、Tailscale 或公网端口映射时填写（选填）"
            htmlFor={customUrlInputId}
            disabled={!isLocal}
            className="md:col-span-2"
            control={
              <OpticalInput
                id={customUrlInputId}
                type="text"
                surface="z2"
                value={customUrl}
                onChange={(event) =>
                  commitFields({ customUrl: event.target.value })
                }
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

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="gab-type-desc">
            所有开关与参数修改自动保存；切换监听模式后需重启后端生效
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {isLocal ? (
              <GabButton
                size="sm"
                variant="secondary"
                onClick={() => void handleAllowFirewall()}
                disabled={allowingFirewall}
              >
                {allowingFirewall ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                放行 Windows 防火墙
              </GabButton>
            ) : null}

            <GabButton
              size="sm"
              variant="secondary"
              onClick={() => void handleRequestRestart(false)}
              disabled={!isLocal || restarting}
            >
              {restarting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {restarting
                ? attempt > 0
                  ? `重连中 (${attempt})…`
                  : "重启中…"
                : "重启后端服务"}
            </GabButton>
          </div>
        </div>
      </SectionGroup>

      {/* Mobile PWA pairing & QR card */}
      <SectionGroup
        indexed
        title="移动端 PWA 扫码配对"
        divider
        bodyClassName="space-y-4"
      >
        <div className="space-y-3">
          <InlineSettingRow
            label="配对目标接入地址"
            description={
              selectedEndpoint ? (
                <span className="font-mono text-[11px]">
                  {selectedEndpoint.mobile_url}
                </span>
              ) : loading ? (
                "正在探测可用接入地址…"
              ) : (
                "暂无可用的接入地址"
              )
            }
            control={
              endpointOptions.length > 0 ? (
                <OpticalSelect
                  options={endpointOptions}
                  value={selectedEndpointId}
                  onChange={setSelectedEndpointId}
                  ariaLabel="配对目标接入地址"
                  placeholder="请选择接入地址"
                  size="md"
                  className="w-full sm:w-72"
                  triggerClassName="w-full"
                />
              ) : null
            }
          />

          <InlineSwitchField
            label="附带 5 分钟一次性免输 PIN 配对码"
            description="扫码后自动完成首登授权，无需在手机端手动输入 PIN 码"
            checked={withPairingCode}
            disabled={!isLocal}
            onChange={setWithPairingCode}
          />

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <GabButton
              variant="primary"
              size="md"
              onClick={() => void handleGenerateQr()}
              disabled={qrBusy || !selectedEndpoint}
            >
              {qrBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {qrBusy ? "生成中…" : "生成配对二维码"}
            </GabButton>

            {endpointOptions.length > 0 ? (
              <>
                <GabButton
                  variant="tonal"
                  size="md"
                  onClick={() => void handleCopyMobileUrl()}
                  disabled={!mobileTargetUrl}
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制移动访问地址
                </GabButton>
                <GabButton
                  variant="ghost"
                  size="md"
                  onClick={() => void handlePreviewMobile()}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  本机预览移动端 (/m)
                </GabButton>
              </>
            ) : null}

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
            <div className="pt-2">
              {qrResult ? (
                <div className="flex flex-col gap-4 pt-2 sm:flex-row sm:items-start">
                  {qrSrc ? (
                    <div className="inline-flex shrink-0 rounded-opt-md bg-white p-3">
                      <img
                        src={qrSrc}
                        alt="移动端配对二维码"
                        width={220}
                        height={220}
                        className="block h-[220px] w-[220px] max-w-full"
                      />
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1 rounded-opt-md bg-surface-1 p-4">
                    <p className="text-[11px] font-medium text-ink-secondary">
                      配对链接
                    </p>
                    <div className="mt-1.5 rounded-opt-sm bg-canvas px-2.5 py-2">
                      <p className="break-all font-mono text-[11px] leading-4 text-ink-secondary">
                        {qrResult.url || "—"}
                      </p>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <GabButton
                        variant="tonal"
                        size="md"
                        onClick={() =>
                          void handleCopy(
                            "pairing-url",
                            qrResult.url ?? "",
                            "配对链接"
                          )
                        }
                        disabled={!qrResult.url}
                        aria-label="复制配对链接"
                      >
                        {copiedKey === "pairing-url" ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        复制配对链接
                      </GabButton>

                      {qrHasTtl && !qrExpired && qrRemaining !== null ? (
                        <GabBadge
                          size="sm"
                          mono
                          title="一次性配对码有效期"
                        >
                          剩余 {qrRemaining}s
                        </GabBadge>
                      ) : null}

                      {qrExpired ? (
                        <span role="status">
                          <GabBadge size="sm" tone="warning">
                            配对码已过期，请重新生成
                          </GabBadge>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </OpticalCollapse>
        </div>
      </SectionGroup>
    </div>
  );
}

export default RemotePortalTab;
