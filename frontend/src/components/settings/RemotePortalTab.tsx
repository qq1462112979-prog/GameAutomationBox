import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  allowRemoteFirewall,
  createRemotePairingQr,
  generateRemotePin,
  logoutRemote,
  revokeAllRemoteDevices,
  revokeRemoteDevice,
  revokeRemoteFirewall,
  saveRemoteConfig,
} from "../../api/client.js";
import type {
  CustomRemoteEndpointItem,
  RemoteConfigPayload,
  RemoteDeviceSession,
  RemoteInfoResponse,
  RemotePairingQrResponse,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { useBackendRestart } from "../../hooks/useBackendRestart.js";
import { useWaterfallAnchorNav } from "../../hooks/useWaterfallAnchorNav.js";
import {
  configStore,
  remoteInfoStore,
  runtimeStore,
  useRemoteInfoState,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { ScrollEdgeFade } from "../ui/ScrollEdgeFade.js";
import {
  VerticalAnchorNav,
  type VerticalAnchorNavItem,
} from "../ui/VerticalAnchorNav.js";
import { RemoteConnectAndPairingSection } from "./remote/RemoteConnectAndPairingSection.js";
import { RemoteDailyReportSection } from "./remote/RemoteDailyReportSection.js";
import { RemoteDevicesSection } from "./remote/RemoteDevicesSection.js";
import {
  copyToClipboard,
  pickDefaultEndpoint,
  validatePortInput,
} from "./remote/remoteHelpers.js";
import { RemoteNetworkSection } from "./remote/RemoteNetworkSection.js";
import { RemotePairingQrModal } from "./remote/RemotePairingQrModal.js";
import { RemoteSecuritySection } from "./remote/RemoteSecuritySection.js";

interface RemoteDraft {
  enabled: boolean;
  portText: string;
  listenHost: string;
  requirePin: boolean;
  pinCode: string;
  serverName: string;
  primaryCustomUrl: string;
  extraCustomUrls: CustomRemoteEndpointItem[];
  tokenTtlHours: number;
  allowMobileAppCors: boolean;
  corsAllowedOrigins: string[];
  dailyReportEnabled: boolean;
  dailyReportTime: string;
}

function buildInitialDraft(info: RemoteInfoResponse | null): RemoteDraft {
  const list = info?.custom_remote_urls ?? [];
  const primaryCustomUrl = list[0]?.url ?? info?.custom_remote_url ?? "";
  const extraCustomUrls = list.slice(1);
  return {
    enabled: Boolean(info?.enabled),
    portText: String(info?.configured_port ?? info?.runtime_port ?? 8765),
    listenHost: info?.listen_host ?? "",
    requirePin: info?.require_pin !== false,
    pinCode: info?.pin_code ?? "",
    serverName: info?.server_name ?? "",
    primaryCustomUrl,
    extraCustomUrls,
    tokenTtlHours: info?.token_ttl_hours ?? 168,
    allowMobileAppCors: info?.allow_mobile_app_cors !== false,
    corsAllowedOrigins: info?.cors_allowed_origins ?? [],
    dailyReportEnabled: info?.daily_report_enabled !== false,
    dailyReportTime: info?.daily_report_time ?? "23:30",
  };
}

function validateDailyReportTime(raw: string): string | null {
  const cleaned = (raw || "").trim();
  if (!cleaned) return "请选择日报生成时间";
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cleaned)) {
    return "日报时间格式应为 HH:MM（00:00–23:59）";
  }
  return null;
}

function validatePinDraft(requirePin: boolean, rawPin: string): string | null {
  if (!requirePin) return null;
  if (!rawPin) return null;
  const trimmed = rawPin.trim();
  if (!trimmed) return "访问 PIN 码不能仅包含空白字符";
  if (trimmed.length < 4 || trimmed.length > 32) {
    return "访问 PIN 码需 4–32 位非空白字符";
  }
  return null;
}

export function RemotePortalTab() {
  const confirm = useConfirm();
  const toast = useToast();

  // 共享外部缓存仓：切换设置子页零骨架闪烁、同页单飞去重
  const { info, loading: initialLoading, refreshing } = useRemoteInfoState();

  const [draft, setDraft] = useState<RemoteDraft>(() => buildInitialDraft(info));
  const draftRef = useRef<RemoteDraft>(draft);
  draftRef.current = draft;

  const hydratedRef = useRef<boolean>(info !== null);
  const dirtyRef = useRef<boolean>(false);

  const [generatingPin, setGeneratingPin] = useState(false);
  const [firewallBusy, setFirewallBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  // 配对模式与 SSOT 二维码弹窗状态
  const [preferredBaseUrl, setPreferredBaseUrl] = useState<string>(() =>
    pickDefaultEndpoint(info?.endpoints ?? [], ""),
  );
  const [pairMode, setPairMode] = useState<"pwa" | "app">("pwa");
  const [withPairingCode, setWithPairingCode] = useState(false);

  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrTargetBaseUrl, setQrTargetBaseUrl] = useState("");
  const [qrLoading, setQrLoading] = useState(false);
  const [qrResult, setQrResult] = useState<RemotePairingQrResponse | null>(null);
  const [qrExpiresAt, setQrExpiresAt] = useState<number>(0);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrReqSeqRef = useRef(0);

  const isLocal = info?.is_local !== false;
  const infoRef = useRef<RemoteInfoResponse | null>(info);
  infoRef.current = info;

  const pinError = useMemo(
    () => validatePinDraft(draft.requirePin, draft.pinCode),
    [draft.requirePin, draft.pinCode],
  );
  const portValidation = useMemo(
    () => validatePortInput(draft.portText),
    [draft.portText],
  );

  // 挂载时按 stale-while-revalidate 策略加载（缓存命中时直接跳过网络请求）
  useEffect(() => {
    void remoteInfoStore.ensureLoaded().catch((err) => {
      toast.push({
        tone: "error",
        title: "加载远程访问信息失败",
        description: describeError(err, "无法读取远程访问状态"),
      });
    });
  }, [toast]);

  const buildSavePayload = useCallback(
    (nextDraft: RemoteDraft): RemoteConfigPayload => {
      const portVal = validatePortInput(nextDraft.portText).port;
      const primaryUrl = nextDraft.primaryCustomUrl.trim();
      const allCustomUrls: CustomRemoteEndpointItem[] = [];
      if (primaryUrl) {
        allCustomUrls.push({
          id: "custom_primary",
          label: "自定义远程地址",
          url: primaryUrl,
        });
      }
      for (const extra of nextDraft.extraCustomUrls) {
        if (extra.url.trim()) {
          allCustomUrls.push(extra);
        }
      }

      const payload: RemoteConfigPayload = {
        enabled: nextDraft.enabled,
        require_pin: nextDraft.requirePin,
        pin_code: nextDraft.pinCode.trim(),
        custom_remote_url: primaryUrl,
        token_ttl_hours: nextDraft.tokenTtlHours,
      };
      if (portVal !== null) {
        payload.port = portVal;
      }
      if (nextDraft.listenHost) {
        payload.listen_host = nextDraft.listenHost;
      } else if (infoRef.current?.listen_host) {
        payload.listen_host = "";
      }
      if (nextDraft.serverName || infoRef.current?.server_name) {
        payload.server_name = nextDraft.serverName.trim();
      }
      if (
        allCustomUrls.length > 1 ||
        (infoRef.current?.custom_remote_urls?.length ?? 0) > 1
      ) {
        payload.custom_remote_urls = allCustomUrls;
      }
      if (
        nextDraft.allowMobileAppCors !==
        (infoRef.current?.allow_mobile_app_cors !== false)
      ) {
        payload.allow_mobile_app_cors = nextDraft.allowMobileAppCors;
      }
      if (
        nextDraft.corsAllowedOrigins.length > 0 ||
        (infoRef.current?.cors_allowed_origins?.length ?? 0) > 0
      ) {
        payload.cors_allowed_origins = nextDraft.corsAllowedOrigins;
      }
      const baselineDailyEnabled =
        infoRef.current?.daily_report_enabled !== false;
      if (nextDraft.dailyReportEnabled !== baselineDailyEnabled) {
        payload.daily_report_enabled = nextDraft.dailyReportEnabled;
      }
      const baselineDailyTime = infoRef.current?.daily_report_time ?? "23:30";
      if (nextDraft.dailyReportTime.trim() !== baselineDailyTime) {
        payload.daily_report_time = nextDraft.dailyReportTime.trim();
      }
      return payload;
    },
    [],
  );

  const autoSave = useAutoSave<RemoteDraft>({
    debounceMs: 350,
    rollbackOnValidationError: false,
    validate: (snapshot) => {
      const pErr = validatePinDraft(snapshot.requirePin, snapshot.pinCode);
      if (pErr) return pErr;
      const portRes = validatePortInput(snapshot.portText);
      if (!portRes.valid) return portRes.error ?? "端口无效";
      const timeErr = validateDailyReportTime(snapshot.dailyReportTime);
      if (timeErr) return timeErr;
      return null;
    },
    save: async (snapshot) => {
      const prevInfo = infoRef.current;
      const payload = buildSavePayload(snapshot);
      const bindingChanged =
        prevInfo !== null &&
        (payload.enabled !== prevInfo.enabled ||
          (payload.port !== undefined &&
            payload.port !== prevInfo.configured_port) ||
          (payload.listen_host !== undefined &&
            payload.listen_host !== (prevInfo.listen_host ?? "")));

      const saved = await saveRemoteConfig(payload);
      remoteInfoStore.applyPatch(saved);
      if (draftRef.current === snapshot) {
        dirtyRef.current = false;
      }
      // 仅监听绑定/端口变化时刷新全局 appMeta，避免无关字段编辑触发全局级联刷新
      if (bindingChanged) {
        void configStore.refreshAppMeta({ force: true }).catch(() => undefined);
      }
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "保存远程配置失败",
        description: describeError(err, "无法保存远程访问配置"),
      });
    },
  });

  // 仅在首次水合或用户无未保存草稿时，用最新远端快照同步表单草稿（杜绝覆盖正在输入的文本）
  useEffect(() => {
    if (!info) return;
    setPreferredBaseUrl((prev) =>
      pickDefaultEndpoint(info.endpoints ?? [], prev),
    );
    if (
      !hydratedRef.current ||
      (!dirtyRef.current &&
        autoSave.status !== "saving" &&
        autoSave.status !== "pending")
    ) {
      hydratedRef.current = true;
      const next = buildInitialDraft(info);
      draftRef.current = next;
      setDraft(next);
    }
  }, [info, autoSave.status]);

  const updateDraft = useCallback(
    (updater: (prev: RemoteDraft) => RemoteDraft) => {
      const next = updater(draftRef.current);
      draftRef.current = next;
      dirtyRef.current = true;
      setDraft(next);
      if (isLocal) {
        autoSave.schedule(next);
      }
    },
    [autoSave, isLocal],
  );

  const handleManualRefresh = useCallback(async () => {
    try {
      await remoteInfoStore.refresh({ force: true });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "刷新远程访问状态失败",
        description: describeError(err, "无法探测最新网卡与防火墙状态"),
      });
    }
  }, [toast]);

  const { restarting, attempt: restartAttempt, restart } = useBackendRestart({
    onReady: async (ctx) => {
      if (ctx?.redirectedUrl) {
        toast.push({
          tone: "success",
          title: "新端口服务已就绪",
          description: `正在自动跳转至端口 ${ctx.targetPort}…`,
        });
        return;
      }
      dirtyRef.current = false;
      await Promise.all([
        remoteInfoStore.refresh({ force: true, silent: true }).catch(() => undefined),
        configStore.refreshAll().catch(() => undefined),
      ]);
      toast.push({
        tone: "success",
        title: "后端服务已重启并重新连接",
        description: "新的监听绑定与远程配置已生效。",
      });
    },
    onTimeout: () => {
      toast.push({
        tone: "warning",
        title: "等待后端恢复超时",
        description: "若修改了端口，请确认新端口未被占用并手动刷新。",
      });
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "重启后端服务失败",
        description: describeError(err, "无法平滑重启后端服务"),
      });
    },
  });

  const handleRestart = useCallback(async () => {
    if (!isLocal || restarting) return;
    await autoSave.flushPending();
    const targetPort = portValidation.port ?? info?.configured_port ?? 8765;
    const runtimePort = info?.runtime_port ?? 8765;
    const portChanged = targetPort !== runtimePort;
    const confirmed = await confirm({
      title: portChanged
        ? `重启并切换至端口 ${targetPort}？`
        : "平滑重启后端服务？",
      description: portChanged
        ? `重启后服务将监听新端口 ${targetPort}，本页面将在检测到新端口就绪后自动跳转。`
        : "将平滑重启 GAB 后台服务以应用最新监听配置，连接会在 1~2 秒内自动恢复。",
      confirmLabel: "平滑重启",
      cancelLabel: "取消",
      tone: "primary",
    });
    if (!confirmed) return;

    toast.push({
      tone: "info",
      title: "正在平滑重启后端服务",
      description: portChanged
        ? `等待新端口 ${targetPort} 就绪并自动跳转…`
        : "连接将在 1~2 秒内自动恢复…",
    });
    await restart();
  }, [
    autoSave,
    confirm,
    info,
    isLocal,
    portValidation.port,
    restart,
    restarting,
    toast,
  ]);

  const handleGeneratePin = useCallback(async () => {
    if (!isLocal || generatingPin) return;
    setGeneratingPin(true);
    try {
      const res = await generateRemotePin();
      remoteInfoStore.applyPatch(res);
      autoSave.cancel();
      dirtyRef.current = false;
      const nextDraft: RemoteDraft = {
        ...draftRef.current,
        pinCode: res.pin_code ?? draftRef.current.pinCode,
      };
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      toast.push({
        tone: "success",
        title: "已生成新的 6 位 PIN 码",
        description: "旧设备会话将需要重新使用新 PIN 码或扫码配对。",
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "生成 PIN 码失败",
        description: describeError(err, "无法随机生成 PIN 码"),
      });
    } finally {
      setGeneratingPin(false);
    }
  }, [autoSave, generatingPin, isLocal, toast]);

  const handleCopyText = useCallback(
    async (text: string, label: string) => {
      const ok = await copyToClipboard(text);
      toast.push({
        tone: ok ? "success" : "warning",
        title: ok ? `已复制${label}` : `复制${label}失败`,
        description: ok ? text : "请手动选中文本复制",
      });
    },
    [toast],
  );

  const handleAllowFirewall = useCallback(async () => {
    if (!isLocal || firewallBusy) return;
    setFirewallBusy(true);
    try {
      const targetPort = portValidation.port ?? info?.configured_port ?? 8765;
      const res = await allowRemoteFirewall({
        port: targetPort,
        cleanup_stale: true,
      });
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "防火墙放行失败",
          description:
            res.error || res.message || "请确认以管理员权限运行 GAB",
        });
      } else {
        toast.push({
          tone: "success",
          title: "Windows 防火墙已放行",
          description: res.message || `已放行入站端口 TCP ${targetPort}`,
        });
      }
      if (res.firewall) {
        remoteInfoStore.applyPatch({ firewall: res.firewall });
      } else {
        await remoteInfoStore
          .refresh({ force: true, silent: true })
          .catch(() => undefined);
      }
    } catch (err) {
      toast.push({
        tone: "error",
        title: "防火墙放行失败",
        description: describeError(err, "操作 Windows 防火墙失败"),
      });
    } finally {
      setFirewallBusy(false);
    }
  }, [firewallBusy, info?.configured_port, isLocal, portValidation.port, toast]);

  const handleRevokeFirewall = useCallback(async () => {
    if (!isLocal || firewallBusy) return;
    const confirmed = await confirm({
      title: "清理全部 GAB 防火墙入站规则？",
      description:
        "将移除由 GAB 自动创建的入站放行规则；后续如需局域网访问可重新一键放行。",
      confirmLabel: "确认清理",
      cancelLabel: "取消",
      tone: "danger",
    });
    if (!confirmed) return;

    setFirewallBusy(true);
    try {
      const res = await revokeRemoteFirewall();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "清理防火墙规则失败",
          description: res.error || res.message || "请确认管理员权限",
        });
      } else {
        toast.push({
          tone: "success",
          title: "防火墙规则已清理",
          description: res.message || "已移除 GAB 防火墙入站规则",
        });
      }
      if (res.firewall) {
        remoteInfoStore.applyPatch({ firewall: res.firewall });
      } else {
        await remoteInfoStore
          .refresh({ force: true, silent: true })
          .catch(() => undefined);
      }
    } catch (err) {
      toast.push({
        tone: "error",
        title: "清理防火墙规则失败",
        description: describeError(err, "无法移除防火墙规则"),
      });
    } finally {
      setFirewallBusy(false);
    }
  }, [confirm, firewallBusy, isLocal, toast]);

  const fetchPairingQr = useCallback(
    async (targetBaseUrl: string, mode: "pwa" | "app", includeCode: boolean) => {
      const seq = ++qrReqSeqRef.current;
      setQrLoading(true);
      setQrError(null);
      try {
        const res = await createRemotePairingQr({
          base_url: targetBaseUrl || undefined,
          with_pairing_code: isLocal && includeCode,
          ...(mode === "app" ? { mode: "app" as const } : {}),
        });
        if (seq !== qrReqSeqRef.current) return;
        setQrResult(res);
        const ttl = Number(res.ttl_seconds ?? 0);
        setQrExpiresAt(ttl > 0 ? Date.now() + ttl * 1000 : 0);
      } catch (err) {
        if (seq !== qrReqSeqRef.current) return;
        const msg = describeError(err, "无法生成配对二维码");
        setQrError(msg);
        toast.push({
          tone: "error",
          title: "生成配对二维码失败",
          description: msg,
        });
      } finally {
        if (seq === qrReqSeqRef.current) {
          setQrLoading(false);
        }
      }
    },
    [isLocal, toast],
  );

  const handleOpenPairingQr = useCallback(
    (explicitBaseUrl?: string, explicitMode: "pwa" | "app" = "pwa") => {
      const targetMode: "pwa" | "app" =
        explicitMode === "app" && isLocal ? "app" : "pwa";
      const resolvedUrl =
        explicitBaseUrl ||
        preferredBaseUrl ||
        pickDefaultEndpoint(infoRef.current?.endpoints ?? [], "");
      if (!resolvedUrl && targetMode === "pwa") {
        toast.push({
          tone: "warning",
          title: "未找到可用接入地址",
          description: "请先填写自定义远程地址或检查本机局域网连接。",
        });
        return;
      }
      if (resolvedUrl) {
        setPreferredBaseUrl(resolvedUrl);
      }
      setPairMode(targetMode);
      setQrTargetBaseUrl(resolvedUrl);
      setQrResult(null);
      setQrExpiresAt(0);
      setQrError(null);
      setQrModalOpen(true);
      void fetchPairingQr(resolvedUrl, targetMode, withPairingCode);
    },
    [fetchPairingQr, isLocal, preferredBaseUrl, toast, withPairingCode],
  );

  const handleRegenerateQr = useCallback(() => {
    void fetchPairingQr(
      qrTargetBaseUrl || preferredBaseUrl,
      pairMode,
      withPairingCode,
    );
  }, [fetchPairingQr, pairMode, preferredBaseUrl, qrTargetBaseUrl, withPairingCode]);

  const handleCloseQrModal = useCallback(() => {
    qrReqSeqRef.current += 1;
    setQrModalOpen(false);
    setQrLoading(false);
  }, []);

  const handleRevokeDevice = useCallback(
    async (device: RemoteDeviceSession) => {
      if (!isLocal || revokingDeviceId) return;
      const isOpenAccess = device.auth_mode === "open_access";
      const confirmed = await confirm({
        title: isOpenAccess
          ? `移除设备记录「${device.device_name || "未命名设备"}」？`
          : `踢下线设备「${device.device_name || "未命名设备"}」？`,
        description: isOpenAccess
          ? "当前处于免 PIN 模式，移除仅清理本次活动记录；如需阻止再次接入，请开启强制 PIN 码鉴权。"
          : "该设备的访问令牌将立即失效，不影响其他已授权设备与当前 PIN 码。",
        confirmLabel: isOpenAccess ? "移除记录" : "踢下线",
        cancelLabel: "取消",
        tone: "danger",
      });
      if (!confirmed) return;

      setRevokingDeviceId(device.device_id);
      try {
        const res = await revokeRemoteDevice(device.device_id);
        remoteInfoStore.applyPatch({ devices: res.devices ?? [] });
        toast.push({
          tone: "success",
          title: isOpenAccess ? "已移除活动设备记录" : "已吊销设备会话",
          description: `${device.device_name || device.device_id} ${isOpenAccess ? "已从列表移除" : "已被踢下线"}`,
        });
      } catch (err) {
        toast.push({
          tone: "error",
          title: isOpenAccess ? "移除设备记录失败" : "吊销设备失败",
          description: describeError(err, "无法移除该设备会话"),
        });
      } finally {
        setRevokingDeviceId(null);
      }
    },
    [confirm, isLocal, revokingDeviceId, toast],
  );

  const handleRevokeAllDevices = useCallback(async () => {
    if (!isLocal || revokingAll) return;
    const confirmed = await confirm({
      title: "将全部已授权远程设备踢下线？",
      description:
        "所有移动端 PWA 与 Android 客户端会话都将立即失效，需重新输入 PIN 或扫码配对。",
      confirmLabel: "全部踢下线",
      cancelLabel: "取消",
      tone: "danger",
    });
    if (!confirmed) return;

    setRevokingAll(true);
    try {
      const res = await revokeAllRemoteDevices(false);
      remoteInfoStore.applyPatch({ devices: res.devices ?? [] });
      toast.push({
        tone: "success",
        title: "已清空全部远程设备会话",
        description: "所有已登录远端设备均需重新认证。",
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "批量踢下线失败",
        description: describeError(err, "无法吊销远程设备会话"),
      });
    } finally {
      setRevokingAll(false);
    }
  }, [confirm, isLocal, revokingAll, toast]);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutRemote();
      runtimeStore.setAuthStatus(null);
      runtimeStore.setAuthRequired(true);
      toast.push({
        tone: "info",
        title: "已退出远程登录",
        description: "请重新输入 PIN 码或扫码配对。",
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "退出登录失败",
        description: describeError(err, "无法退出远程会话"),
      });
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, toast]);

  const allCustomUrls = useMemo<CustomRemoteEndpointItem[]>(() => {
    const items: CustomRemoteEndpointItem[] = [];
    if (draft.primaryCustomUrl.trim()) {
      items.push({
        id: "custom_primary",
        label: "自定义远程地址",
        url: draft.primaryCustomUrl.trim(),
      });
    }
    return [...items, ...draft.extraCustomUrls];
  }, [draft.extraCustomUrls, draft.primaryCustomUrl]);

  const endpoints = info?.endpoints ?? [];
  const lanInterfaces = info?.lan_interfaces ?? [];
  const devices = info?.devices ?? [];
  const qrTargetEndpoint = useMemo(
    () => endpoints.find((ep) => ep.base_url === qrTargetBaseUrl) ?? null,
    [endpoints, qrTargetBaseUrl],
  );

  const remoteSections = useMemo<readonly VerticalAnchorNavItem[]>(() => {
    const base: VerticalAnchorNavItem[] = [
      { id: "connect", label: "连接与扫码配对" },
      { id: "network", label: "监听与端口配置" },
      { id: "security", label: "安全与跨端接入" },
    ];
    if (isLocal) {
      base.push({ id: "devices", label: "远程设备管理" });
    }
    base.push({ id: "dailyReport", label: "离线日报与同步" });
    return base;
  }, [isLocal]);

  const {
    bodyScrollRef,
    activeSection,
    arrivedSection,
    registerSection,
    handleSelectSection,
  } = useWaterfallAnchorNav<
    "connect" | "network" | "security" | "devices" | "dailyReport"
  >(remoteSections, "connect");

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:gap-7"
      data-testid="remote-portal-tab"
      data-settings-scroll-lock="true"
    >
      <aside className="gab-scroll-thin shrink-0 md:w-44 md:overflow-y-auto md:pb-6 xl:w-48">
        <VerticalAnchorNav
          items={remoteSections}
          activeId={activeSection}
          onSelect={handleSelectSection}
          ariaLabel="远程访问区块导航"
        />
      </aside>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          ref={bodyScrollRef}
          className="optical-section-scope gab-scroll-thin gab-scroll-stable min-h-0 min-w-0 flex-1 space-y-8 pb-10 md:overflow-y-auto md:pr-2"
        >
          {/* 01 / 远程连接与扫码配对（置顶统一入口：状态 + 局域网/虚拟局域网链接 + 一键弹窗扫码） */}
          <div
            ref={registerSection("connect")}
            data-waterfall-section="connect"
            data-arrived={arrivedSection === "connect" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <RemoteConnectAndPairingSection
              info={info}
              isLocal={isLocal}
              initialLoading={initialLoading}
              refreshing={refreshing}
              restarting={restarting}
              restartAttempt={restartAttempt}
              loggingOut={loggingOut}
              withPairingCode={withPairingCode}
              endpoints={endpoints}
              preferredBaseUrl={preferredBaseUrl}
              onRefresh={() => void handleManualRefresh()}
              onRestart={() => void handleRestart()}
              onLogout={() => void handleLogout()}
              onToggleWithPairingCode={(next) => setWithPairingCode(next)}
              onOpenPairingQr={handleOpenPairingQr}
              onCopyText={(text, label) => void handleCopyText(text, label)}
            />
          </div>

          {/* 02 / 网络监听与端口配置 */}
          <div
            ref={registerSection("network")}
            data-waterfall-section="network"
            data-arrived={arrivedSection === "network" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <RemoteNetworkSection
              info={info}
              isLocal={isLocal}
              saveStatus={autoSave.status}
              saveError={pinError ? null : autoSave.errorMessage}
              enabled={draft.enabled}
              portDraft={draft.portText}
              listenHost={draft.listenHost}
              serverName={draft.serverName}
              primaryCustomUrl={draft.primaryCustomUrl}
              customUrls={allCustomUrls}
              lanInterfaces={lanInterfaces}
              firewallBusy={firewallBusy}
              restarting={restarting}
              restartAttempt={restartAttempt}
              onToggleEnabled={(next) =>
                updateDraft((prev) => ({ ...prev, enabled: next }))
              }
              onPortChange={(next) =>
                updateDraft((prev) => ({ ...prev, portText: next }))
              }
              onListenHostChange={(next) =>
                updateDraft((prev) => ({ ...prev, listenHost: next }))
              }
              onServerNameChange={(next) =>
                updateDraft((prev) => ({ ...prev, serverName: next }))
              }
              onPrimaryCustomUrlChange={(next) =>
                updateDraft((prev) => ({ ...prev, primaryCustomUrl: next }))
              }
              onAddCustomUrl={(label, url) =>
                updateDraft((prev) => {
                  if (!prev.primaryCustomUrl.trim()) {
                    return { ...prev, primaryCustomUrl: url };
                  }
                  const nextId = `custom_${Date.now()}`;
                  return {
                    ...prev,
                    extraCustomUrls: [
                      ...prev.extraCustomUrls,
                      { id: nextId, label, url },
                    ],
                  };
                })
              }
              onRemoveCustomUrl={(id) =>
                updateDraft((prev) => ({
                  ...prev,
                  extraCustomUrls: prev.extraCustomUrls.filter(
                    (item) => item.id !== id,
                  ),
                }))
              }
              onAllowFirewall={() => void handleAllowFirewall()}
              onRevokeFirewall={() => void handleRevokeFirewall()}
              onRestart={() => void handleRestart()}
            />
          </div>

          {/* 03 / 安全鉴权与跨端接入 */}
          <div
            ref={registerSection("security")}
            data-waterfall-section="security"
            data-arrived={arrivedSection === "security" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <RemoteSecuritySection
              isLocal={isLocal}
              requirePin={draft.requirePin}
              pinCode={draft.pinCode}
              pinError={pinError}
              tokenTtlHours={draft.tokenTtlHours}
              allowMobileAppCors={draft.allowMobileAppCors}
              corsAllowedOrigins={draft.corsAllowedOrigins}
              generatingPin={generatingPin}
              onToggleRequirePin={(next) =>
                updateDraft((prev) => ({ ...prev, requirePin: next }))
              }
              onPinChange={(next) =>
                updateDraft((prev) => ({ ...prev, pinCode: next }))
              }
              onCopyPin={() => void handleCopyText(draft.pinCode, "PIN 码")}
              onGeneratePin={() => void handleGeneratePin()}
              onTtlChange={(hours) =>
                updateDraft((prev) => ({ ...prev, tokenTtlHours: hours }))
              }
              onToggleMobileAppCors={(next) =>
                updateDraft((prev) => ({ ...prev, allowMobileAppCors: next }))
              }
              onAddCorsOrigin={(origin) =>
                updateDraft((prev) => ({
                  ...prev,
                  corsAllowedOrigins: prev.corsAllowedOrigins.includes(origin)
                    ? prev.corsAllowedOrigins
                    : [...prev.corsAllowedOrigins, origin],
                }))
              }
              onRemoveCorsOrigin={(origin) =>
                updateDraft((prev) => ({
                  ...prev,
                  corsAllowedOrigins: prev.corsAllowedOrigins.filter(
                    (item) => item !== origin,
                  ),
                }))
              }
            />
          </div>

          {/* 04 / 已授权远程设备管理 */}
          {isLocal ? (
            <div
              ref={registerSection("devices")}
              data-waterfall-section="devices"
              data-arrived={arrivedSection === "devices" ? "true" : undefined}
              className="gab-waterfall-section scroll-mt-2"
            >
              <RemoteDevicesSection
                devices={devices}
                revokingDeviceId={revokingDeviceId}
                revokingAll={revokingAll}
                onRevokeDevice={(device) => void handleRevokeDevice(device)}
                onRevokeAllDevices={() => void handleRevokeAllDevices()}
              />
            </div>
          ) : null}

          {/* 05 / 离线日报与同步 */}
          <div
            ref={registerSection("dailyReport")}
            data-waterfall-section="dailyReport"
            data-arrived={arrivedSection === "dailyReport" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <RemoteDailyReportSection
              isLocal={isLocal}
              enabled={draft.dailyReportEnabled}
              time={draft.dailyReportTime}
              timeError={validateDailyReportTime(draft.dailyReportTime)}
              onToggleEnabled={(next) =>
                updateDraft((prev) => ({
                  ...prev,
                  dailyReportEnabled: next,
                }))
              }
              onTimeChange={(next) =>
                updateDraft((prev) => ({ ...prev, dailyReportTime: next }))
              }
            />
          </div>
        </div>
        <ScrollEdgeFade
          targetRef={bodyScrollRef}
          topHeight={24}
          bottomHeight={36}
        />
      </div>

      {/* SSOT 配对二维码弹窗 */}
      <RemotePairingQrModal
        open={qrModalOpen}
        mode={pairMode}
        targetEndpoint={qrTargetEndpoint}
        withPairingCode={withPairingCode}
        loading={qrLoading}
        result={qrResult}
        expiresAt={qrExpiresAt}
        error={qrError}
        onClose={handleCloseQrModal}
        onRegenerate={handleRegenerateQr}
        onCopyText={(text, label) => void handleCopyText(text, label)}
      />
    </div>
  );
}

export default RemotePortalTab;
