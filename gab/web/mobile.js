// GameAutomationBox (GAB) - 安卓移动控制台前端逻辑
let mState = {
    config: { games: [], tools: [], queues: [], schedules: [], settings: {}, remote: {} },
    running_tools: {},
    queue_state: { running: false, step_results: [] },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: []
};

let mAuthStatus = { is_local: false, auth_required: false, authenticated: true };
let mWs = null;
let mWsFailCount = 0;
let mWsReconnectTimer = null;
let mPollTimer = null;
let mProcTimer = null;
let mProcessData = null;
let mActivePage = "overview";
let mActiveTermSubtab = "logs";
let mTermFilter = "all";
let mStdinTargetId = "";
let mStepEditorOpen = false;
let mDeferredInstallPrompt = null;
let mConfirmResolver = null;
let mShutdownTickTimer = null;

const TOKEN_STORAGE_KEY = "gab_remote_token";
const BOOKMARK_STORAGE_KEY = "gab_mobile_bookmarks";

const POST_ACTION_LABELS = {
    none: "无动作",
    close_games: "关游戏与模拟器",
    close_gab_window: "关 GAB 窗口",
    exit_gab: "退出 GAB 服务",
    system_sleep: "电脑休眠",
    system_shutdown: "电脑关机"
};

function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function showMobileToast(msg, color = "#3b82f6") {
    const wrap = document.getElementById("mToastContainer");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "m-toast";
    el.style.borderLeftColor = color;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3000);
}

function getStoredToken() {
    try {
        return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
    } catch (e) {
        return "";
    }
}

function setStoredToken(tok) {
    try {
        if (tok) localStorage.setItem(TOKEN_STORAGE_KEY, tok);
        else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch (e) {}
}

function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

// -------------------------------------------------------------------------
// 初始化、Service Worker 与认证流程
// -------------------------------------------------------------------------
window.addEventListener("DOMContentLoaded", async () => {
    const hostEl = document.getElementById("mHostSub");
    if (hostEl) hostEl.textContent = window.location.host || "-";
    const infoHost = document.getElementById("mInfoCurrentHost");
    if (infoHost) infoHost.textContent = window.location.origin;

    saveBookmarkAutomatically(window.location.origin, "当前节点");
    registerPwaServiceWorker();
    initPwaInstallPromptBanner();
    renderBookmarks();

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

function dismissInstallBanner() {
    localStorage.setItem("gab_m_install_dismissed", "1");
    const banner = document.getElementById("mInstallBanner");
    if (banner) banner.style.display = "none";
}

async function triggerNativePwaInstall() {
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

function openInstallGuideSheet() {
    const titleEl = document.getElementById("mSheetTitle");
    const bodyEl = document.getElementById("mSheetBody");
    const bd = document.getElementById("mSheetBackdrop");
    if (!titleEl || !bodyEl || !bd) return;
    titleEl.textContent = "添加 GAB 到安卓桌面";
    bodyEl.innerHTML = `
        <div class="m-card u-mob-bcbea1">
            <div class="m-card-title u-mob-0ab292">方式一：Chrome / Edge 浏览器 (推荐)</div>
            <div class="m-sub-text">
                1. 点击浏览器右上角 <b>⋮ 菜单</b><br>
                2. 选择 <b>「添加到主屏幕」</b> 或 <b>「安装应用」</b><br>
                3. 确认名称为 <b>GAB</b> 后添加，桌面即出现独立图标，打开后全屏无地址栏运行。
            </div>
        </div>
        <div class="m-card u-mob-bcbea1">
            <div class="m-card-title u-mob-0ab292">方式二：外出远程访问 (Tailscale / Radmin / FRP)</div>
            <div class="m-sub-text">
                若外出使用蜂窝流量控制家中电脑，只需打开手机上的异地组网客户端，再从本页「常用连接地址书签」保存对应的远程地址即可一键直达。
            </div>
        </div>
        ${mDeferredInstallPrompt ? `<button class="m-btn m-btn-primary" onclick="closeMobileSheet(); triggerNativePwaInstall();">立即调起系统安装</button>` : ""}
    `;
    bd.classList.add("open");
}

async function mApiCall(url, method = "GET", body = null) {
    const headers = { "Content-Type": "application/json" };
    const tok = getStoredToken();
    if (tok) headers["X-GAB-Token"] = tok;

    const opts = { method, headers, credentials: "same-origin" };
    if (body !== null) opts.body = JSON.stringify(body);

    const resp = await fetch(url, opts);
    if (resp.status === 401) {
        showAuthOverlay("登录凭证已失效或需要访问口令");
        throw new Error("需要访问口令认证");
    }
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        const rawDetail = err.detail ?? err.error ?? err.message;
        let msg = `请求失败 (${resp.status})`;
        if (typeof rawDetail === "string" && rawDetail.trim()) {
            msg = rawDetail;
        } else if (Array.isArray(rawDetail) && rawDetail.length > 0) {
            msg = rawDetail
                .map((item) => (typeof item === "string" ? item : item?.msg || JSON.stringify(item)))
                .join("; ");
        } else if (rawDetail && typeof rawDetail === "object") {
            msg = rawDetail.msg || rawDetail.message || JSON.stringify(rawDetail);
        }
        throw new Error(msg);
    }
    return await resp.json();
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
                body: JSON.stringify({ code: pairCode, remember: true })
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
        mAuthStatus = st;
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

async function submitMobilePinAuth() {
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
            body: JSON.stringify({ pin, remember })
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
        mAuthStatus.authenticated = true;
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

async function mobileLogout() {
    try {
        await fetch("/api/remote/logout", { method: "POST", credentials: "same-origin" });
    } catch (e) {}
    setStoredToken("");
    mWsFailCount = 0;
    if (mWsReconnectTimer) { clearTimeout(mWsReconnectTimer); mWsReconnectTimer = null; }
    if (mWs) {
        mWs.onopen = null;
        mWs.onclose = null;
        mWs.onmessage = null;
        mWs.onerror = null;
        try { mWs.close(); } catch (e) {}
        mWs = null;
    }
    if (mPollTimer) { clearInterval(mPollTimer); mPollTimer = null; }
    if (mProcTimer) { clearInterval(mProcTimer); mProcTimer = null; }
    if (mShutdownTickTimer) { clearInterval(mShutdownTickTimer); mShutdownTickTimer = null; }
    updateConnBadge(false, "已退出");
    showAuthOverlay("");
}

async function startMobileSession() {
    await manualRefreshAll();
    connectMobileWebSocket();
    startMobileProcessPolling();
    startShutdownCountdownLoop();
}

function updateConnBadge(online, label) {
    const badge = document.getElementById("mConnBadge");
    const txt = document.getElementById("mConnText");
    const chEl = document.getElementById("mInfoChannel");
    if (badge) badge.classList.toggle("offline", !online);
    if (txt) txt.textContent = label;
    if (chEl) chEl.textContent = label;
}

function connectMobileWebSocket() {
    if (mPollTimer) return;
    if (mWsReconnectTimer) {
        clearTimeout(mWsReconnectTimer);
        mWsReconnectTimer = null;
    }
    if (mWs && (mWs.readyState === WebSocket.OPEN || mWs.readyState === WebSocket.CONNECTING)) {
        return;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const tok = getStoredToken();
    const qs = tok ? `?token=${encodeURIComponent(tok)}` : "";
    try {
        mWs = new WebSocket(`${proto}//${location.host}/ws${qs}`);
    } catch (e) {
        startMobileHttpPollFallback();
        return;
    }

    mWs.onopen = () => {
        mWsFailCount = 0;
        updateConnBadge(true, "WS 实时");
    };

    mWs.onclose = (ev) => {
        mWs = null;
        if (ev && ev.code === 4401) {
            showAuthOverlay("会话已过期，请重新输入访问口令");
            return;
        }
        mWsFailCount += 1;
        if (mWsFailCount >= 2) {
            startMobileHttpPollFallback();
            return;
        }
        updateConnBadge(false, "重连中");
        if (!mWsReconnectTimer) {
            mWsReconnectTimer = setTimeout(() => {
                mWsReconnectTimer = null;
                connectMobileWebSocket();
            }, 2500);
        }
    };

    mWs.onmessage = (evt) => {
        try {
            const msg = JSON.parse(evt.data);
            handleMobileWsMessage(msg);
        } catch (e) {}
    };
}

function startMobileHttpPollFallback() {
    if (mPollTimer) return;
    updateConnBadge(true, "HTTP 轮询");
    mPollTimer = setInterval(async () => {
        try {
            const data = await mApiCall("/api/events/poll");
            const newLogs = data.logs || [];
            if (newLogs.length !== (mState.logs || []).length ||
                newLogs[newLogs.length - 1] !== (mState.logs || [])[(mState.logs || []).length - 1]) {
                mState.logs = newLogs;
                renderMobileLogs();
            }
            mState.running_tools = data.running_tools || {};
            mState.queue_state = data.queue_state || { running: false };
            mState.schedule_states = data.schedule_states || {};
            mState.shutdown_remaining_seconds = data.shutdown_remaining_seconds || 0;
            renderMobileOverviewDynamic();
            renderMobileCockpit();
            renderMobileSchedules();
            renderShutdownBanner();
        } catch (e) {
            updateConnBadge(false, "连接中断");
        }
    }, 1800);
}

function handleMobileWsMessage(msg) {
    const maxLines = (mState.config.settings && mState.config.settings.max_log_lines) || 1500;
    if (msg.type === "init_logs") {
        mState.logs = msg.data.logs || [];
        mState.running_tools = msg.data.running_tools || {};
        mState.queue_state = msg.data.queue_state || { running: false };
        mState.schedule_states = msg.data.schedule_states || {};
        mState.shutdown_remaining_seconds = msg.data.shutdown_remaining_seconds || 0;
        renderMobileLogs();
        renderMobileOverviewDynamic();
        renderMobileCockpit();
        renderMobileSchedules();
        renderShutdownBanner();
    } else if (msg.type === "monitor_tick") {
        mState.running_tools = msg.data || {};
        renderMobileOverviewDynamic();
        renderMobileCockpit();
        renderMobileGamesAndTools();
    } else if (msg.type === "log") {
        const line = typeof msg.data === "string" ? msg.data : (msg.data?.line || "");
        if (!line) return;
        mState.logs.push(line);
        if (mState.logs.length > maxLines) mState.logs.shift();
        appendMobileLogLine(line);
    } else if (msg.type === "logs_cleared") {
        mState.logs = [];
        renderMobileLogs();
    } else if (msg.type === "status_change") {
        manualRefreshAll();
    } else if (msg.type === "process_refresh") {
        mobileRefreshProcesses();
    } else if (msg.type === "queue_update") {
        mState.queue_state = msg.data || { running: false };
        renderMobileOverviewDynamic();
        renderMobileCockpit();
        renderMobileSchedules();
    } else if (msg.type === "schedule_update") {
        mState.schedule_states = msg.data || {};
        renderMobileOverviewDynamic();
        renderMobileSchedules();
    } else if (msg.type === "anomaly") {
        showMobileToast(`[异常告警] ${msg.data.tool_name}: ${msg.data.summary}`, "#ef4444");
        manualRefreshAll();
    } else if (msg.type === "shutdown_countdown") {
        mState.shutdown_remaining_seconds = Number(msg.data?.remaining_seconds || 0);
        renderShutdownBanner();
    }
}

async function manualRefreshAll() {
    try {
        const data = await mApiCall("/api/state");
        mState = data;
        renderAllMobile();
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
        if (mActivePage === "processes" || Object.keys(mState.running_tools || {}).length > 0) {
            mobileRefreshProcesses();
        }
    }, 5000);
}

async function mobileRefreshProcesses() {
    try {
        const res = await mApiCall("/api/system/game-processes");
        if (res.success) {
            mProcessData = res.data;
            renderMobileProcessList();
        }
    } catch (e) {}
}

