// 安卓移动入口与远程控制管理弹窗 (Mobile PWA + LAN/Remote + QR)
import { uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, openModal } from "../core/utils.js";
import { mountGabSelect, getGabSelectVal } from "../ui/select.js";

export async function openRemotePortalModal() {
    openModal("remotePortalModal");
    await loadRemotePortalInfo();
}

export async function loadRemotePortalInfo() {
    try {
        const info = await apiCall("/api/remote/info");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
    } catch (e) {
        showToast("读取远程入口状态失败: " + e.message, "#ef4444");
    }
}

export function renderRemotePortalInfo(info) {
    if (!info) return;
    const badge = document.getElementById("remoteBindBadge");
    if (badge) {
        const isOpen = info.runtime_listen_host === "0.0.0.0";
        badge.className = isOpen ? "tag tag-active" : "tag";
        badge.textContent = isOpen
            ? `局域网/远程监听中 (0.0.0.0:${info.runtime_port})`
            : `仅本机监听 (127.0.0.1:${info.runtime_port})`;
    }

    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = info.needs_restart ? "flex" : "none";
    }

    const chkEnabled = document.getElementById("remEnabledChk");
    const chkPin = document.getElementById("remRequirePinChk");
    const pinInput = document.getElementById("remPinInput");
    const customInput = document.getElementById("remCustomUrlInput");
    if (chkEnabled) chkEnabled.checked = Boolean(info.enabled);
    if (chkPin) chkPin.checked = Boolean(info.require_pin);
    if (pinInput && info.is_local) pinInput.value = info.pin_code || "";
    if (customInput) customInput.value = info.custom_remote_url || "";

    const fwText = document.getElementById("remFirewallText");
    const fwBtn = document.getElementById("remFirewallBtn");
    if (fwText && info.firewall) {
        fwText.textContent = info.firewall.message || "-";
        fwText.style.color = info.firewall.allowed ? "#10b981" : "#f59e0b";
    }
    if (fwBtn && info.firewall) {
        fwBtn.textContent = info.firewall.allowed ? "重新放行" : "一键放行端口";
    }

    const endpoints = info.endpoints || [];
    const epOpts = endpoints.map(ep => ({
        value: ep.base_url,
        label: `${ep.label} (${ep.base_url})`
    }));
    const prevVal = getGabSelectVal("remoteEndpointSelect");
    const chosenVal = epOpts.some(o => o.value === prevVal)
        ? prevVal
        : (epOpts[0]?.value || `http://127.0.0.1:${info.runtime_port || 8765}`);

    mountGabSelect("remoteEndpointSelect", epOpts, chosenVal, () => refreshSelectedRemoteQr());
}

export function onRemoteFieldPreviewChange() {
    if (!uiState.currentRemoteInfo) return;
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const runtimeOpen = uiState.currentRemoteInfo.runtime_listen_host === "0.0.0.0";
    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = (enabled !== runtimeOpen) ? "flex" : "none";
    }
}

export async function refreshSelectedRemoteQr() {
    const baseUrl = getGabSelectVal("remoteEndpointSelect");
    const withPair = Boolean(document.getElementById("remWithPairChk")?.checked);
    const qrBox = document.getElementById("remoteQrBox");
    const urlText = document.getElementById("remoteQrUrlText");
    if (!baseUrl || !qrBox) return;

    try {
        const res = await apiCall("/api/remote/pairing-qr", "POST", {
            base_url: baseUrl,
            with_pairing_code: withPair
        });
        uiState.currentQrTargetUrl = res.url || "";
        qrBox.innerHTML = res.svg || "";
        if (urlText) {
            urlText.textContent = withPair
                ? `${uiState.currentQrTargetUrl}  (5分钟内免密有效)`
                : uiState.currentQrTargetUrl;
        }
    } catch (e) {
        qrBox.innerHTML = `<span class="remote-err-text">${escapeHtml(e.message)}</span>`;
    }
}

export async function saveRemotePortalConfig(andRestart = false) {
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const requirePin = Boolean(document.getElementById("remRequirePinChk")?.checked);
    const pinCode = (document.getElementById("remPinInput")?.value || "").trim();
    const customUrl = (document.getElementById("remCustomUrlInput")?.value || "").trim();

    try {
        const info = await apiCall("/api/remote/config", "POST", {
            enabled,
            require_pin: requirePin,
            pin_code: pinCode,
            custom_remote_url: customUrl,
            token_ttl_hours: uiState.currentRemoteInfo?.token_ttl_hours || 168
        });
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
        refreshState();
        showToast("已保存安卓远程接入配置", "#10b981");

        if (andRestart) {
            await restartGabRemoteBinding();
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function regenerateRemotePinNow() {
    try {
        const info = await apiCall("/api/remote/generate-pin", "POST");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        showToast(`已生成新口令: ${info.pin_code}`, "#10b981");
    } catch (e) {
        showToast("生成口令失败: " + e.message, "#ef4444");
    }
}

export async function allowRemoteFirewallNow() {
    try {
        const res = await apiCall("/api/remote/firewall-allow", "POST");
        if (res.success) {
            showToast(res.message || "已放行防火墙端口", "#10b981");
            await loadRemotePortalInfo();
        } else {
            showToast(res.error || "放行失败", "#ef4444");
        }
    } catch (e) {
        showToast("放行防火墙失败: " + e.message, "#ef4444");
    }
}

export async function restartGabRemoteBinding() {
    try {
        showToast("正在平滑重启监听服务...", "#3b82f6");
        await apiCall("/api/remote/restart-server", "POST");
    } catch (e) { }

    for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 750));
        try {
            const info = await apiCall("/api/remote/info");
            uiState.currentRemoteInfo = info;
            renderRemotePortalInfo(info);
            await refreshSelectedRemoteQr();
            await refreshState();
            showToast("监听服务已重启并生效", "#10b981");
            return;
        } catch (err) { }
    }
    showToast("请稍后手动刷新页面确认服务状态", "#f59e0b");
}

export async function copyRemoteMobileUrl() {
    const url = uiState.currentQrTargetUrl || `${getGabSelectVal("remoteEndpointSelect")}/m`;
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        showToast("已复制手机端访问链接", "#10b981");
    } catch (e) {
        showToast("复制失败，请手动选中链接复制", "#f59e0b");
    }
}

export function previewMobilePortalLocally() {
    const port = uiState.currentRemoteInfo?.runtime_port || 8765;
    window.open(`http://127.0.0.1:${port}/m`, "_blank", "width=430,height=860");
}
