// GameAutomationBox (GAB) - 安卓移动控制台 ES Module 入口与实时会话通道
import {
    getStoredToken,
    mApiCall,
    mSession,
    mState,
    registerMobileHooks,
    replaceMobileState,
    setStoredToken,
    showMobileToast,
} from "./js/mobile_state.js";
import { createRealtimeSync } from "./js/shared/realtime_sync.js";
import { installInputAutofillGuard } from "./js/shared/input_guard.js";
import * as mobileViewsMod from "./mobile_views.js";
import * as mobilePanelsMod from "./mobile_panels.js";

let mProcTimer = null;
let mDeferredInstallPrompt = null;

function updateConnBadge(online, label) {
    const badge = document.getElementById("mConnBadge");
    const txt = document.getElementById("mConnText");
    const chEl = document.getElementById("mInfoChannel");
    if (badge) badge.classList.toggle("offline", !online);
    if (txt) txt.textContent = label;
    if (chEl) chEl.textContent = label;
}

const mobileRealtimeSync = createRealtimeSync({
    pollMs: 1800,
    keepPollWhenConnected: false,
    stopReconnectWhenPolling: true,
    getToken: () => getStoredToken(),
    fetchPollData: () => mApiCall("/api/events/poll"),
    onOpen: () => updateConnBadge(true, "WS 实时"),
    onReconnecting: () => updateConnBadge(false, "重连中"),
    onAuthExpired: () => showAuthOverlay("会话已过期，请重新输入访问口令"),
    onFallbackStart: () => updateConnBadge(true, "HTTP 轮询"),
    onMessage: (msg) => handleMobileWsMessage(msg),
    onPollData: (data) => {
        const newLogs = data.logs || [];
        const prevLogs = mState.logs || [];
        if (newLogs.length !== prevLogs.length || newLogs[newLogs.length - 1] !== prevLogs[prevLogs.length - 1]) {
            mState.logs = newLogs;
            mobilePanelsMod.renderMobileLogs();
        }
        mState.running_tools = data.running_tools || {};
        mState.queue_state = data.queue_state || { running: false };
        mState.schedule_states = data.schedule_states || {};
        mState.shutdown_remaining_seconds = data.shutdown_remaining_seconds || 0;
        mobileViewsMod.renderMobileOverviewDynamic();
        mobileViewsMod.renderMobileCockpit();
        mobilePanelsMod.renderMobileSchedules();
        mobileViewsMod.renderShutdownBanner();
    },
    onPollError: () => updateConnBadge(false, "连接中断"),
});

function isStandalonePwa() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

function registerPwaServiceWorker() {
    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
}

function initPwaInstallPromptBanner() {
    if (isStandalonePwa()) return;
    if (localStorage.getItem("gab_m_install_dismissed") === "1") return;
    const banner = document.getElementById("mInstallBanner");
    if (banner) banner.style.display = "flex";
}

export function dismissInstallBanner() {
    localStorage.setItem("gab_m_install_dismissed", "1");
    const banner = document.getElementById("mInstallBanner");
    if (banner) banner.style.display = "none";
}

export async function triggerNativePwaInstall() {
    if (!mDeferredInstallPrompt) {
        openInstallGuideSheet();
        return;
    }
    mDeferredInstallPrompt.prompt();
    try {
        const res = await mDeferredInstallPrompt.userChoice;
        if (res && res.outcome === "accepted") {
            dismissInstallBanner();
            showMobileToast("已发起添加到桌面安装", "#10b981");
        }
    } catch (e) {}
    mDeferredInstallPrompt = null;
}

export function openInstallGuideSheet() {
    const titleEl = document.getElementById("mSheetTitle");
    const bodyEl = document.getElementById("mSheetBody");
    const bd = document.getElementById("mSheetBackdrop");
    if (!titleEl || !bodyEl || !bd) return;
    titleEl.textContent = "添加 GAB 到安卓桌面";
    bodyEl.innerHTML = `
        <div class="m-card m-guide-card">
            <div class="m-card-title m-guide-title">方式一：Chrome / Edge 浏览器 (推荐)</div>
            <div class="m-sub-text">
                1. 点击浏览器右上角 <b>⋮ 菜单</b><br>
                2. 选择 <b>「添加到主屏幕」</b> 或 <b>「安装应用」</b><br>
                3. 确认名称为 <b>GAB</b> 后添加，桌面即出现独立图标，打开后全屏无地址栏运行。
            </div>
        </div>
        <div class="m-card m-guide-card">
            <div class="m-card-title m-guide-title">方式二：外出远程访问 (Tailscale / Radmin / FRP)</div>
            <div class="m-sub-text">
                若外出使用蜂窝流量控制家中电脑，只需打开手机上的异地组网客户端，再从本页「常用连接地址书签」保存对应的远程地址即可一键直达。
            </div>
        </div>
        ${mDeferredInstallPrompt ? `<button class="m-btn m-btn-primary" onclick="closeMobileSheet(); triggerNativePwaInstall();">立即调起系统安装</button>` : ""}
    `;
    bd.classList.add("open");
}

function showAuthOverlay(errMsg) {
    const ov = document.getElementById("mAuthOverlay");
    const desc = document.getElementById("mAuthHostDesc");
    const errEl = document.getElementById("mAuthError");
    if (desc) desc.textContent = `目标主机：${window.location.host}`;
    if (errEl) {
        if (errMsg) {
            errEl.textContent = errMsg;
            errEl.style.display = "block";
        } else {
            errEl.style.display = "none";
        }
    }
    if (ov) ov.style.display = "flex";
    setTimeout(() => document.getElementById("mAuthPinInput")?.focus(), 80);
}

function hideAuthOverlay() {
    const ov = document.getElementById("mAuthOverlay");
    if (ov) ov.style.display = "none";
}

async function bootstrapAuthAndConnect() {
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get("pair");
    if (pairCode) {
        try {
            const resp = await fetch("/api/remote/pair", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ code: pairCode, remember: true }),
            });
            if (resp.ok) {
                const data = await resp.json();
                if (data.token) setStoredToken(data.token);
                params.delete("pair");
                const cleanUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : "");
                window.history.replaceState({}, "", cleanUrl);
                showMobileToast("扫码配对成功", "#10b981");
            } else {
                const err = await resp.json().catch(() => ({}));
                showAuthOverlay(err.detail || "免密配对码已失效，请输入口令解锁");
                params.delete("pair");
                window.history.replaceState({}, "", window.location.pathname);
                return;
            }
        } catch (e) {
            showAuthOverlay("配对请求异常，请检查网络后输入口令");
            return;
        }
    }

    try {
        const headers = {};
        const tok = getStoredToken();
        if (tok) headers["X-GAB-Token"] = tok;
        const resp = await fetch("/api/remote/auth-status", { headers, credentials: "same-origin" });
        const st = await resp.json();
        mSession.authStatus = st;
        const logoutBtn = document.getElementById("mBtnLogout");
        if (logoutBtn) logoutBtn.style.display = st.auth_required ? "inline-flex" : "none";

        if (st.auth_required && !st.authenticated) {
            showAuthOverlay("");
            return;
        }
        hideAuthOverlay();
        await startMobileSession();
    } catch (e) {
        updateConnBadge(false, "无法连接电脑");
        showMobileToast("无法连接 GAB 后端，请确认电脑端已开启服务", "#ef4444");
    }
}

export async function submitMobilePinAuth() {
    const input = document.getElementById("mAuthPinInput");
    const remember = document.getElementById("mAuthRemember")?.checked ?? true;
    const errEl = document.getElementById("mAuthError");
    const pin = (input?.value || "").trim();
    if (!pin) {
        if (errEl) {
            errEl.textContent = "请输入访问口令";
            errEl.style.display = "block";
        }
        return;
    }

    try {
        const resp = await fetch("/api/remote/auth", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ pin, remember }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (errEl) {
                errEl.textContent = data.detail || "口令校验失败";
                errEl.style.display = "block";
            }
            return;
        }
        if (data.token) setStoredToken(data.token);
        if (input) input.value = "";
        hideAuthOverlay();
        mSession.authStatus.authenticated = true;
        const logoutBtn = document.getElementById("mBtnLogout");
        if (logoutBtn) logoutBtn.style.display = "inline-flex";
        showMobileToast("口令验证通过", "#10b981");
        await startMobileSession();
    } catch (e) {
        if (errEl) {
            errEl.textContent = "网络请求失败：" + e.message;
            errEl.style.display = "block";
        }
    }
}

export async function mobileLogout() {
    try {
        await fetch("/api/remote/logout", { method: "POST", credentials: "same-origin" });
    } catch (e) {}
    setStoredToken("");
    mobileRealtimeSync.disconnect();
    if (mProcTimer) { clearInterval(mProcTimer); mProcTimer = null; }
    if (mSession.shutdownTickTimer) { clearInterval(mSession.shutdownTickTimer); mSession.shutdownTickTimer = null; }
    updateConnBadge(false, "已退出");
    showAuthOverlay("");
}

async function startMobileSession() {
    await manualRefreshAll();
    mobileRealtimeSync.connect();
    startMobileProcessPolling();
    mobileViewsMod.startShutdownCountdownLoop();
}

function handleMobileWsMessage(msg) {
    const maxLines = (mState.config.settings && mState.config.settings.max_log_lines) || 1500;
    if (msg.type === "init_logs") {
        mState.logs = msg.data.logs || [];
        mState.running_tools = msg.data.running_tools || {};
        mState.queue_state = msg.data.queue_state || { running: false };
        mState.schedule_states = msg.data.schedule_states || {};
        mState.shutdown_remaining_seconds = msg.data.shutdown_remaining_seconds || 0;
        mobilePanelsMod.renderMobileLogs();
        mobileViewsMod.renderMobileOverviewDynamic();
        mobileViewsMod.renderMobileCockpit();
        mobilePanelsMod.renderMobileSchedules();
        mobileViewsMod.renderShutdownBanner();
    } else if (msg.type === "monitor_tick") {
        mState.running_tools = msg.data || {};
        mobileViewsMod.renderMobileOverviewDynamic();
        mobileViewsMod.renderMobileCockpit();
        mobileViewsMod.renderMobileGamesAndTools();
    } else if (msg.type === "log") {
        const line = typeof msg.data === "string" ? msg.data : (msg.data?.line || "");
        if (!line) return;
        mState.logs.push(line);
        if (mState.logs.length > maxLines) mState.logs.shift();
        mobilePanelsMod.appendMobileLogLine(line);
    } else if (msg.type === "logs_cleared") {
        mState.logs = [];
        mobilePanelsMod.renderMobileLogs();
    } else if (msg.type === "status_change") {
        manualRefreshAll();
    } else if (msg.type === "process_refresh") {
        mobileRefreshProcesses();
    } else if (msg.type === "queue_update") {
        mState.queue_state = msg.data || { running: false };
        mobileViewsMod.renderMobileOverviewDynamic();
        mobileViewsMod.renderMobileCockpit();
        mobilePanelsMod.renderMobileSchedules();
    } else if (msg.type === "schedule_update") {
        mState.schedule_states = msg.data || {};
        mobileViewsMod.renderMobileOverviewDynamic();
        mobilePanelsMod.renderMobileSchedules();
    } else if (msg.type === "anomaly") {
        showMobileToast(`[异常告警] ${msg.data.tool_name}: ${msg.data.summary}`, "#ef4444");
        manualRefreshAll();
    } else if (msg.type === "shutdown_countdown") {
        mState.shutdown_remaining_seconds = Number(msg.data?.remaining_seconds || 0);
        mobileViewsMod.renderShutdownBanner();
    }
}

export async function manualRefreshAll() {
    try {
        const data = await mApiCall("/api/state");
        replaceMobileState(data);
        mobileViewsMod.renderAllMobile();
        await mobileRefreshProcesses();
    } catch (e) {
        if (!String(e.message || "").includes("口令")) {
            showMobileToast("刷新状态失败: " + e.message, "#ef4444");
        }
    }
}

function startMobileProcessPolling() {
    if (mProcTimer) return;
    mProcTimer = setInterval(() => {
        if (mSession.activePage === "processes" || Object.keys(mState.running_tools || {}).length > 0) {
            mobileRefreshProcesses();
        }
    }, 5000);
}

export async function mobileRefreshProcesses() {
    try {
        const res = await mApiCall("/api/system/game-processes");
        if (res.success) {
            mSession.processData = res.data;
            mobileViewsMod.renderMobileProcessList();
        }
    } catch (e) {}
}

registerMobileHooks({
    showAuthOverlay,
    manualRefreshAll,
    mobileRefreshProcesses,
    renderMobileOverviewDynamic: mobileViewsMod.renderMobileOverviewDynamic,
});

// 显式导出 HTML 模板所需回调至 window（替代隐式全局脚本作用域与全模块透传）
const mobileExportsToBind = {
    dismissInstallBanner,
    triggerNativePwaInstall,
    openInstallGuideSheet,
    submitMobilePinAuth,
    mobileLogout,
    manualRefreshAll,
    mobileRefreshProcesses,
    cancelShutdownFromMobile: mobilePanelsMod.cancelShutdownFromMobile,
    closeMobileLogModal: mobilePanelsMod.closeMobileLogModal,
    closeMobileSheet: mobilePanelsMod.closeMobileSheet,
    confirmSaveBookmark: mobilePanelsMod.confirmSaveBookmark,
    jumpToBookmark: mobilePanelsMod.jumpToBookmark,
    jumpToTerminalSubtab: mobileViewsMod.jumpToTerminalSubtab,
    mobileClearAnomalies: mobilePanelsMod.mobileClearAnomalies,
    mobileClearLogs: mobilePanelsMod.mobileClearLogs,
    mobileKillAllGames: mobilePanelsMod.mobileKillAllGames,
    mobileKillProcessFromBtn: mobilePanelsMod.mobileKillProcessFromBtn,
    mobileRunTool: mobileViewsMod.mobileRunTool,
    mobileSendStdin: mobilePanelsMod.mobileSendStdin,
    mobileStartQueue: mobileViewsMod.mobileStartQueue,
    mobileStopAnyActive: mobileViewsMod.mobileStopAnyActive,
    mobileStopQueue: mobileViewsMod.mobileStopQueue,
    mobileStopTool: mobileViewsMod.mobileStopTool,
    mobileStopWebService: mobileViewsMod.mobileStopWebService,
    openMobileHistoryLog: mobilePanelsMod.openMobileHistoryLog,
    openMobileStdinTargetPicker: mobilePanelsMod.openMobileStdinTargetPicker,
    openMobileTerminalFilterPicker: mobilePanelsMod.openMobileTerminalFilterPicker,
    promptSaveCurrentOrCustomEndpoint: mobilePanelsMod.promptSaveCurrentOrCustomEndpoint,
    removeBookmark: mobilePanelsMod.removeBookmark,
    resolveMobileConfirm: mobilePanelsMod.resolveMobileConfirm,
    stopMobileSchedule: mobilePanelsMod.stopMobileSchedule,
    switchMobilePage: mobileViewsMod.switchMobilePage,
    switchTerminalSubtab: mobilePanelsMod.switchTerminalSubtab,
    toggleMobileQueueStep: mobileViewsMod.toggleMobileQueueStep,
    toggleMobileSchedule: mobilePanelsMod.toggleMobileSchedule,
    toggleMobileStepEditor: mobileViewsMod.toggleMobileStepEditor,
    triggerMobileSchedule: mobilePanelsMod.triggerMobileSchedule,
};
for (const [k, v] of Object.entries(mobileExportsToBind)) {
    if (typeof v === "function") {
        window[k] = v;
    }
}

window.addEventListener("DOMContentLoaded", async () => {
    installInputAutofillGuard(document);
    const hostEl = document.getElementById("mHostSub");
    if (hostEl) hostEl.textContent = window.location.host || "-";
    const infoHost = document.getElementById("mInfoCurrentHost");
    if (infoHost) infoHost.textContent = window.location.origin;

    mobilePanelsMod.saveBookmarkAutomatically(window.location.origin, "当前节点");
    registerPwaServiceWorker();
    initPwaInstallPromptBanner();
    mobilePanelsMod.renderBookmarks();

    await bootstrapAuthAndConnect();
});

window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    mDeferredInstallPrompt = e;
    const btn = document.getElementById("mBtnNativeInstall");
    if (btn) btn.style.display = "inline-flex";
    const banner = document.getElementById("mInstallBanner");
    if (banner && !isStandalonePwa()) {
        banner.style.display = "flex";
    }
});
