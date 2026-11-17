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
        <div class="m-card" style="background:var(--bg-input);">
            <div class="m-card-title" style="font-size:13px; margin-bottom:6px;">方式一：Chrome / Edge 浏览器 (推荐)</div>
            <div class="m-sub-text">
                1. 点击浏览器右上角 <b>⋮ 菜单</b><br>
                2. 选择 <b>「添加到主屏幕」</b> 或 <b>「安装应用」</b><br>
                3. 确认名称为 <b>GAB</b> 后添加，桌面即出现独立图标，打开后全屏无地址栏运行。
            </div>
        </div>
        <div class="m-card" style="background:var(--bg-input);">
            <div class="m-card-title" style="font-size:13px; margin-bottom:6px;">方式二：外出远程访问 (Tailscale / Radmin / FRP)</div>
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
    if (mWs) {
        try { mWs.close(); } catch (e) {}
        mWs = null;
    }
    if (mPollTimer) { clearInterval(mPollTimer); mPollTimer = null; }
    if (mProcTimer) { clearInterval(mProcTimer); mProcTimer = null; }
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
        setTimeout(connectMobileWebSocket, 2500);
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
        const line = msg.data.line;
        mState.logs.push(line);
        if (mState.logs.length > maxLines) mState.logs.shift();
        appendMobileLogLine(line);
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

// -------------------------------------------------------------------------
// 页面与标签切换
// -------------------------------------------------------------------------
function switchMobilePage(page) {
    mActivePage = page;
    document.querySelectorAll(".m-page").forEach(p => p.classList.toggle("active", p.id === `mpage-${page}`));
    document.querySelectorAll(".m-nav-btn").forEach(b => b.classList.toggle("active", b.getAttribute("data-mpage") === page));
    if (page === "processes") {
        mobileRefreshProcesses();
    } else if (page === "terminal") {
        scrollMobileLogsToBottom();
    }
}

function switchTerminalSubtab(tab) {
    mActiveTermSubtab = tab;
    ["logs", "anomalies", "history"].forEach(t => {
        document.getElementById(`mTermTab_${t}`)?.classList.toggle("active", t === tab);
        document.getElementById(`mTermPanel_${t}`)?.classList.toggle("active", t === tab);
    });
    if (tab === "logs") scrollMobileLogsToBottom();
}

function jumpToTerminalSubtab(tab) {
    switchMobilePage("terminal");
    switchTerminalSubtab(tab);
}

// -------------------------------------------------------------------------
// 全局渲染
// -------------------------------------------------------------------------
function renderAllMobile() {
    renderMobileOverviewDynamic();
    renderMobileGamesAndTools();
    renderMobileCockpit();
    renderMobileProcessList();
    renderMobileLogs();
    renderMobileAnomalies();
    renderMobileHistory();
    renderMobileSchedules();
    renderShutdownBanner();
    syncMobileStdinTargetLabel();
}

function startShutdownCountdownLoop() {
    if (mShutdownTickTimer) return;
    mShutdownTickTimer = setInterval(() => {
        if (mState.shutdown_remaining_seconds > 0) {
            mState.shutdown_remaining_seconds = Math.max(0, mState.shutdown_remaining_seconds - 1);
            renderShutdownBanner();
        }
    }, 1000);
}

function renderShutdownBanner() {
    const banner = document.getElementById("mShutdownBanner");
    const txt = document.getElementById("mShutdownText");
    if (!banner || !txt) return;
    const rem = Number(mState.shutdown_remaining_seconds || 0);
    if (rem > 0) {
        banner.style.display = "flex";
        txt.textContent = `电脑将在 ${rem} 秒后自动关机`;
    } else {
        banner.style.display = "none";
    }
}

async function cancelShutdownFromMobile() {
    try {
        const res = await mApiCall("/api/system/cancel-shutdown", "POST");
        mState.shutdown_remaining_seconds = 0;
        renderShutdownBanner();
        showMobileToast(res.message || "已取消系统关机", "#10b981");
    } catch (e) {
        showMobileToast("取消关机失败: " + e.message, "#ef4444");
    }
}

function getMainQueue() {
    const queues = mState.config.queues || [];
    if (queues.length > 0) return queues[0];
    return { id: "queue_daily_main", name: "日常任务序列", steps: [] };
}

function renderMobileOverviewDynamic() {
    const tools = mState.config.tools || [];
    const runningMap = mState.running_tools || {};
    const runCount = Object.keys(runningMap).length;
    const activeScheds = (mState.config.schedules || []).filter(s => s.enabled).length;
    const anomCount = (mState.anomalies || []).length;

    const elRun = document.getElementById("mStatRunning");
    if (elRun) {
        elRun.textContent = runCount;
        elRun.style.color = runCount > 0 ? "var(--c-active)" : "var(--text-primary)";
    }
    const elTools = document.getElementById("mStatTools");
    if (elTools) elTools.textContent = tools.length;
    const elSched = document.getElementById("mStatSchedules");
    if (elSched) elSched.textContent = activeScheds;
    const elAnom = document.getElementById("mStatAnomalies");
    if (elAnom) {
        elAnom.textContent = anomCount;
        elAnom.style.color = anomCount > 0 ? "var(--c-danger)" : "var(--text-primary)";
    }

    const navRunBadge = document.getElementById("mNavRunBadge");
    if (navRunBadge) {
        navRunBadge.style.display = runCount > 0 ? "inline-flex" : "none";
        navRunBadge.textContent = runCount;
    }
    const navAnomBadge = document.getElementById("mNavAnomBadge");
    if (navAnomBadge) {
        navAnomBadge.style.display = anomCount > 0 ? "inline-flex" : "none";
        navAnomBadge.textContent = anomCount;
    }
    const tabAnom = document.getElementById("mTabAnomCount");
    if (tabAnom) tabAnom.textContent = anomCount;

    const qState = mState.queue_state || { running: false };
    const anyActive = runCount > 0 || qState.running;

    const termStopBtn = document.getElementById("mBtnTermStop");
    if (termStopBtn) termStopBtn.style.display = anyActive ? "inline-flex" : "none";

    // 运行中快速控制卡片
    const activeCard = document.getElementById("mActiveRunSummary");
    if (activeCard) {
        if (anyActive) {
            const items = Object.values(runningMap);
            const names = items.map(i => `${i.tool_name} (${fmtClock(i.elapsed_seconds)})`).join(" · ");
            activeCard.style.display = "block";
            activeCard.innerHTML = `
                <div class="m-row-between">
                    <div style="min-width:0;">
                        <div class="m-card-title" style="font-size:13px; color:var(--c-active);">任务正在执行</div>
                        <div class="m-sub-text" style="margin-top:2px;">${escapeHtml(names || qState.queue_name || "序列运行中")}</div>
                    </div>
                    <div class="m-inline-actions">
                        <button class="m-btn m-btn-xs" onclick="switchMobilePage('terminal')">看日志</button>
                        <button class="m-btn m-btn-danger m-btn-xs" onclick="mobileStopAnyActive()">紧急停止</button>
                    </div>
                </div>`;
        } else {
            activeCard.style.display = "none";
        }
    }

    // 渲染主序列状态
    const q = getMainQueue();
    const qTitle = document.getElementById("mQueueTitle");
    if (qTitle) qTitle.textContent = q.name || "日常任务序列";

    const qBadge = document.getElementById("mQueueBadge");
    if (qBadge) {
        if (qState.running && Number(qState.wait_remaining_seconds || 0) > 0) {
            qBadge.className = "m-tag primary";
            qBadge.textContent = `步间等待 ${qState.wait_remaining_seconds}s`;
        } else if (qState.running) {
            qBadge.className = "m-tag active";
            qBadge.textContent = `执行中 ${(qState.current_step_index || 0) + 1}/${qState.total_steps || 1}`;
        } else {
            qBadge.className = "m-tag";
            qBadge.textContent = "空闲待命";
        }
    }

    const btnStart = document.getElementById("mBtnQueueStart");
    const btnDry = document.getElementById("mBtnQueueDry");
    const btnStop = document.getElementById("mBtnQueueStop");
    if (btnStart) btnStart.style.display = qState.running ? "none" : "inline-flex";
    if (btnDry) btnDry.style.display = qState.running ? "none" : "inline-flex";
    if (btnStop) btnStop.style.display = qState.running ? "inline-flex" : "none";

    const stepsBar = document.getElementById("mQueueStepsBar");
    if (stepsBar) {
        const steps = q.steps || [];
        const results = qState.step_results || [];
        if (steps.length === 0) {
            stepsBar.innerHTML = `<span class="m-sub-text">暂无步骤，请在电脑端编排序列。</span>`;
        } else {
            stepsBar.innerHTML = steps.map((st, idx) => {
                const tool = tools.find(t => t.id === st.tool_id);
                const tName = tool ? tool.name : st.tool_id;
                const r = results.find(x => x.step_id === st.step_id);
                let cls = st.enabled ? "" : "disabled";
                if (r?.status === "running") cls = "running";
                else if (r?.status === "completed") cls = "done";
                else if (r?.status === "failed" || r?.status === "stuck") cls = "failed";
                return `<span class="m-step-chip ${cls}">${idx + 1}. ${escapeHtml(tName)}</span>`;
            }).join("");
        }
    }

    const editorEl = document.getElementById("mQueueStepsEditor");
    if (editorEl) {
        editorEl.style.display = mStepEditorOpen ? "flex" : "none";
        if (mStepEditorOpen) {
            const steps = q.steps || [];
            editorEl.innerHTML = steps.map((st, idx) => {
                const tool = tools.find(t => t.id === st.tool_id);
                const tName = tool ? tool.name : st.tool_id;
                const isPreset = (st.param_mode !== "custom");
                const argsLabel = isPreset ? "脚本库预设" : (st.override_args ? `自定义: ${st.override_args}` : "自定义(空)");
                return `
                <div class="m-step-edit-row">
                    <div style="min-width:0;">
                        <div style="font-size:12.5px; font-weight:600;">${idx + 1}. ${escapeHtml(tName)}</div>
                        <div class="m-sub-text" style="font-size:11px;">
                            <span style="color:${isPreset ? '#10b981' : '#38bdf8'}; font-weight:600;">${argsLabel}</span> · 等待 ${st.wait_after_seconds || 0}s
                        </div>
                    </div>
                    <label class="m-switch">
                        <input type="checkbox" ${st.enabled ? "checked" : ""} onchange="toggleMobileQueueStep(${idx}, this.checked)">
                        <span class="m-switch-slider"></span>
                    </label>
                </div>`;
            }).join("");
        }
    }
}

function toggleMobileStepEditor() {
    mStepEditorOpen = !mStepEditorOpen;
    const btnTxt = document.getElementById("mStepEditorBtnText");
    if (btnTxt) btnTxt.textContent = mStepEditorOpen ? "收起步骤" : "步骤管理";
    renderMobileOverviewDynamic();
}

async function toggleMobileQueueStep(idx, enabled) {
    const q = getMainQueue();
    if (!q.steps || !q.steps[idx]) return;
    q.steps[idx].enabled = Boolean(enabled);
    try {
        await mApiCall("/api/queues", "POST", q);
        renderMobileOverviewDynamic();
        showMobileToast("序列步骤已保存", "#10b981");
    } catch (e) {
        showMobileToast("保存步骤失败: " + e.message, "#ef4444");
    }
}

async function mobileStartQueue(dryRun) {
    try {
        const q = getMainQueue();
        await mApiCall("/api/queues", "POST", q);
        const res = await mApiCall(`/api/queues/${encodeURIComponent(q.id)}/start?dry_run=${dryRun}`, "POST");
        if (res.success) {
            showMobileToast(dryRun ? "已启动沙盒演练序列" : (res.message || "序列已启动"), "#10b981");
            manualRefreshAll();
        } else {
            showMobileToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showMobileToast("启动序列失败: " + e.message, "#ef4444");
    }
}

async function mobileStopQueue() {
    const ok = await showMobileConfirm("强制终止任务序列", "将中断当前步骤并清理关联的游戏与模拟器进程，确认继续？", "确认终止");
    if (!ok) return;
    try {
        const res = await mApiCall("/api/queues/stop", "POST");
        showMobileToast(res.message || "已终止任务序列", "#ef4444");
        manualRefreshAll();
    } catch (e) {
        showMobileToast(e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 游戏与脚本快捷控台
// -------------------------------------------------------------------------
function getGameFallbackAvatarSrc(game) {
    return "";
}

function getGameAvatarSrc(game) {
    const execPath = (game?.game_exec_path || "").trim();
    if (execPath) {
        return `/api/games/icon?path=${encodeURIComponent(execPath)}&size=64`;
    }
    return getGameFallbackAvatarSrc(game);
}

function renderMobileGamesAndTools() {
    const container = document.getElementById("mGamesToolsContainer");
    if (!container) return;

    const games = mState.config.games || [];
    const tools = mState.config.tools || [];
    const runningMap = mState.running_tools || {};

    if (tools.length === 0) {
        container.innerHTML = `<div class="m-card"><div class="m-sub-text">暂无已配置的脚本工具，请先在电脑端 GAB 导入。</div></div>`;
        return;
    }

    const groups = [];
    const usedToolIds = new Set();
    for (const g of games) {
        const inner = tools.filter(t => t.game_id === g.id);
        inner.forEach(t => usedToolIds.add(t.id));
        if (inner.length > 0) groups.push({ game: g, tools: inner });
    }
    const orphanTools = tools.filter(t => !usedToolIds.has(t.id));
    if (orphanTools.length > 0) {
        groups.push({ game: { id: "_other", name: "未归类脚本", platform: "pc", icon_key: "generic" }, tools: orphanTools });
    }

    container.innerHTML = groups.map(({ game, tools: innerTools }) => {
        const avatarSrc = getGameAvatarSrc(game, innerTools);
        const fallbackSrc = getGameFallbackAvatarSrc(game, innerTools);
        const onErrorAttr = fallbackSrc && fallbackSrc !== avatarSrc
            ? `onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${fallbackSrc}';}else{this.style.display='none';}"`
            : `onerror="this.style.display='none'"`;
        const avatarHtml = avatarSrc
            ? `<img class="m-game-avatar" src="${avatarSrc}" alt="" ${onErrorAttr}>`
            : "";
        const platTag = game.platform === "emulator" ? "模拟器" : "PC 客户端";

        const toolsHtml = innerTools.map(tool => {
            const isRun = Boolean(runningMap[tool.id]);
            const statusTag = isRun
                ? `<span class="m-tag active">运行中</span>`
                : `<span class="m-tag">${escapeHtml(tool.last_status || "idle")}</span>`;

            return `
            <div class="m-tool-item ${isRun ? "is-running" : ""}">
                <div class="m-tool-head">
                    <span class="m-tool-name">${escapeHtml(tool.name)}</span>
                    ${statusTag}
                </div>
                <div class="m-btn-row">
                    ${isRun ? `
                        <button class="m-btn m-btn-danger m-btn-sm m-flex-1" onclick="mobileStopTool('${escapeHtml(tool.id)}')">强制终止脚本</button>
                    ` : `
                        <button class="m-btn m-btn-primary m-btn-sm m-flex-1" onclick="mobileRunTool('${escapeHtml(tool.id)}', false)">立即运行</button>
                        <button class="m-btn m-btn-sm" onclick="mobileRunTool('${escapeHtml(tool.id)}', true)">演练</button>
                    `}
                </div>
            </div>`;
        }).join("");

        return `
        <div class="m-game-card">
            <div class="m-game-header">
                <div class="m-game-title-group">
                    ${avatarHtml}
                    <span style="font-weight:700; font-size:13.5px;">${escapeHtml(game.name)}</span>
                </div>
                <span class="m-tag">${platTag}</span>
            </div>
            ${toolsHtml}
        </div>`;
    }).join("");
}

async function mobileRunTool(toolId, dryRun) {
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(toolId)}/run`, "POST", {
            override_args: "",
            use_gui: false,
            dry_run: dryRun
        });
        showMobileToast(res.message || "已启动工具", res.success ? "#10b981" : "#ef4444");
        manualRefreshAll();
    } catch (e) {
        showMobileToast("启动失败: " + e.message, "#ef4444");
    }
}

async function mobileStopTool(toolId) {
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(toolId)}/stop`, "POST");
        showMobileToast(res.message || "已强制终止任务", "#ef4444");
        manualRefreshAll();
    } catch (e) {
        showMobileToast("终止失败: " + e.message, "#ef4444");
    }
}

async function mobileStopAnyActive() {
    const qState = mState.queue_state || {};
    if (qState.running) {
        await mobileStopQueue();
        return;
    }
    const ids = Object.keys(mState.running_tools || {});
    if (ids.length === 0) {
        showMobileToast("当前没有运行中的任务", "#3b82f6");
        return;
    }
    const ok = await showMobileConfirm("终止运行中任务", "确定强制停止当前所有正在执行的自动化脚本及关联游戏进程吗？", "强制终止");
    if (!ok) return;
    for (const id of ids) {
        await mobileStopTool(id);
    }
}

async function mobileKillAllGames() {
    const ok = await showMobileConfirm("一键清理全部进程", "将强行关闭电脑上全部关联的模拟器与游戏客户端进程，确认继续？", "全部清理");
    if (!ok) return;
    try {
        const res = await mApiCall("/api/system/kill-all-games", "POST", {});
        showMobileToast(res.message || "已清理所有相关进程", "#10b981");
        mobileRefreshProcesses();
    } catch (e) {
        showMobileToast("清理失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 进程与运行态监测页面
// -------------------------------------------------------------------------
function renderMobileCockpit() {
    const listEl = document.getElementById("mCockpitList");
    const badgeEl = document.getElementById("mCockpitBadge");
    if (!listEl) return;
    const items = Object.values(mState.running_tools || {});

    if (badgeEl) {
        badgeEl.textContent = items.length > 0 ? `${items.length} 运行中` : "待命";
        badgeEl.className = items.length > 0 ? "m-tag active" : "m-tag";
    }

    if (items.length === 0) {
        listEl.innerHTML = `<div class="m-sub-text">暂无正在运行的脚本任务。</div>`;
        return;
    }

    listEl.innerHTML = items.map(item => {
        const elapsed = Number(item.elapsed_seconds || 0);
        const idle = Number(item.idle_seconds || 0);
        const maxDur = Number(item.max_duration_seconds || 0);
        const maxIdle = Number(item.log_idle_limit_seconds || 0);
        const durPct = maxDur > 0 ? Math.min(100, Math.round((elapsed / maxDur) * 100)) : 0;
        const idlePct = maxIdle > 0 ? Math.min(100, Math.round((idle / maxIdle) * 100)) : 0;
        const durCls = durPct >= 85 ? "danger" : (durPct >= 65 ? "warn" : "");
        const idleCls = idlePct >= 80 ? "danger" : (idlePct >= 50 ? "warn" : "");
        let gameTag = `<span class="m-tag">${escapeHtml(item.game_status_label || "未绑进程")}</span>`;
        if (item.game_status_label === "重启/重连中" || item.game_status_label === "收尾确认中") {
            gameTag = `<span class="m-tag" style="color:#f59e0b;border-color:#f59e0b;">${escapeHtml(item.game_status_label)}</span>`;
        } else if (item.game_alive === true || item.game_status_label === "已完成" || item.game_status_label === "收尾中") {
            gameTag = `<span class="m-tag active">${escapeHtml(item.game_status_label || "游戏在线")}</span>`;
        } else if (item.game_alive === false) {
            gameTag = `<span class="m-tag danger">${escapeHtml(item.game_status_label || "游戏离线")}</span>`;
        }

        return `
        <div class="m-cockpit-item">
            <div class="m-row-between" style="margin-bottom:6px;">
                <div style="display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap;">
                    <span style="font-weight:700; font-size:13px;">${escapeHtml(item.tool_name)}</span>
                    ${gameTag}
                </div>
                <button class="m-btn m-btn-danger m-btn-xs" onclick="mobileStopTool('${escapeHtml(item.tool_id)}')">终止</button>
            </div>
            <div class="m-sub-text" style="font-size:11px;">
                PID: ${item.pid || "-"} · 模式: ${escapeHtml(item.mode_label || "直连")} · 已跑 ${fmtClock(elapsed)}${maxDur > 0 ? " / " + fmtClock(maxDur) : ""}
            </div>
            ${maxDur > 0 ? `<div class="m-meter-track"><div class="m-meter-fill ${durCls}" style="width:${durPct}%;"></div></div>` : ""}
            ${maxIdle > 0 ? `
                <div class="m-sub-text" style="font-size:11px; margin-top:5px;">日志静默: ${fmtClock(idle)} / ${fmtClock(maxIdle)}</div>
                <div class="m-meter-track"><div class="m-meter-fill ${idleCls}" style="width:${idlePct}%;"></div></div>
            ` : ""}
        </div>`;
    }).join("");
}

function renderMobileProcessList() {
    const container = document.getElementById("mProcessList");
    const totalTag = document.getElementById("mProcTotalTag");
    if (!container) return;

    const d = mProcessData;
    if (!d) {
        container.innerHTML = `<div class="m-sub-text">正在扫描系统进程...</div>`;
        return;
    }

    const all = [
        ...(d.emulators || []).map(p => ({ ...p, cat: "模拟器" })),
        ...(d.games || []).map(p => ({ ...p, cat: "游戏" })),
        ...(d.tools || []).map(p => ({ ...p, cat: "脚本" })),
        ...(d.others || []).map(p => ({ ...p, cat: "关联" }))
    ];

    if (totalTag) totalTag.textContent = `${all.length} 活跃`;

    if (all.length === 0) {
        container.innerHTML = `<div class="m-sub-text">当前未检测到活跃的模拟器、游戏或脚本进程。</div>`;
        return;
    }

    container.innerHTML = all.map(p => `
        <div class="m-proc-item">
            <div class="m-row-between">
                <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span style="font-weight:700; font-size:12.5px;">${escapeHtml(p.display_name || p.name)}</span>
                        <span class="m-tag primary">${escapeHtml(p.cat)}</span>
                    </div>
                    <div class="m-sub-text" style="font-size:11px; margin-top:2px;">
                        ${escapeHtml(p.name)} · PID ${p.pid} · ${p.memory_mb || 0} MB · 运行 ${escapeHtml(p.uptime || "-")}
                    </div>
                </div>
                <button class="m-btn m-btn-danger m-btn-xs" onclick="mobileKillSingleProcess(${Number(p.pid)}, '${escapeHtml(p.name)}')">强杀</button>
            </div>
        </div>
    `).join("");
}

async function mobileKillSingleProcess(pid, name) {
    const ok = await showMobileConfirm("强杀进程", `确认终止进程 ${name} (PID: ${pid}) 吗？`, "强杀");
    if (!ok) return;
    try {
        const res = await mApiCall("/api/system/kill-process", "POST", { pid });
        showMobileToast(res.message || "已终止进程", "#10b981");
        mobileRefreshProcesses();
    } catch (e) {
        showMobileToast("强杀失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 终端日志、异常诊断与运行历史
// -------------------------------------------------------------------------
function classifyLogLine(line) {
    const low = String(line || "").toLowerCase();
    if (low.includes("[error]") || low.includes("错误") || low.includes("失败") || low.includes("exception") || low.includes("traceback") || low.includes("卡死")) {
        return "err";
    }
    if (low.includes("[warn]") || low.includes("警告") || low.includes("重试")) return "warn";
    if (low.includes("完成") || low.includes("成功") || low.includes("已就绪")) return "ok";
    if (low.includes("[gab") || low.includes("[系统")) return "sys";
    return "";
}

function lineMatchesFilter(line) {
    if (mTermFilter === "all") return true;
    const text = String(line || "");
    if (mTermFilter === "__gab__") {
        return text.includes("[GAB系统]") || text.includes("[模拟器控制]") || text.includes("[GAB]");
    }
    return text.includes(`[${mTermFilter}]`);
}

function renderMobileLogs() {
    const box = document.getElementById("mTerminalBox");
    if (!box) return;
    const logs = (mState.logs || []).filter(lineMatchesFilter);
    const slice = logs.slice(-400);
    box.innerHTML = slice.map(line => `<div class="m-log-line ${classifyLogLine(line)}">${escapeHtml(line)}</div>`).join("");
    scrollMobileLogsToBottom();
}

function appendMobileLogLine(line) {
    if (!lineMatchesFilter(line)) return;
    const box = document.getElementById("mTerminalBox");
    if (!box) return;
    const div = document.createElement("div");
    div.className = `m-log-line ${classifyLogLine(line)}`;
    div.textContent = line;
    box.appendChild(div);
    while (box.childElementCount > 450) {
        box.removeChild(box.firstElementChild);
    }
    scrollMobileLogsToBottom();
}

function scrollMobileLogsToBottom() {
    const chk = document.getElementById("mChkAutoScroll");
    const box = document.getElementById("mTerminalBox");
    if (box && (!chk || chk.checked)) {
        box.scrollTop = box.scrollHeight;
    }
}

function openMobileTerminalFilterPicker() {
    const tools = mState.config.tools || [];
    const opts = [
        { value: "all", label: "全部输出" },
        { value: "__gab__", label: "GAB" },
        ...tools.map(t => ({ value: t.name, label: t.name }))
    ];
    openMobileSheetPicker("筛选终端日志来源", opts, mTermFilter, (val) => {
        mTermFilter = val;
        const matched = opts.find(o => o.value === val);
        const lbl = document.getElementById("mTermFilterLabel");
        if (lbl) lbl.textContent = matched ? matched.label : "全部输出";
        renderMobileLogs();
    });
}

function syncMobileStdinTargetLabel() {
    const tools = mState.config.tools || [];
    const runningIds = Object.keys(mState.running_tools || {});
    if (!mStdinTargetId || !tools.some(t => t.id === mStdinTargetId)) {
        mStdinTargetId = runningIds[0] || (tools[0]?.id || "");
    }
    const matched = tools.find(t => t.id === mStdinTargetId);
    const lbl = document.getElementById("mStdinTargetLabel");
    if (lbl) lbl.textContent = matched ? matched.name : "无目标";
}

function openMobileStdinTargetPicker() {
    const tools = mState.config.tools || [];
    if (tools.length === 0) return;
    const opts = tools.map(t => ({ value: t.id, label: t.name }));
    openMobileSheetPicker("选择交互指令目标脚本", opts, mStdinTargetId, (val) => {
        mStdinTargetId = val;
        syncMobileStdinTargetLabel();
    });
}

async function mobileClearLogs() {
    try {
        await mApiCall("/api/logs/clear", "POST");
        mState.logs = [];
        renderMobileLogs();
    } catch (e) {
        showMobileToast("清空失败: " + e.message, "#ef4444");
    }
}

async function mobileSendStdin() {
    const input = document.getElementById("mStdinInput");
    const text = input?.value || "";
    if (!mStdinTargetId) {
        showMobileToast("未选择目标脚本", "#f59e0b");
        return;
    }
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(mStdinTargetId)}/stdin`, "POST", { text });
        if (res.success) {
            if (input) input.value = "";
            showMobileToast("指令已发送", "#10b981");
        } else {
            showMobileToast(res.error || "该脚本未在运行或不支持输入", "#ef4444");
        }
    } catch (e) {
        showMobileToast("发送失败: " + e.message, "#ef4444");
    }
}

function renderMobileAnomalies() {
    const container = document.getElementById("mAnomalyList");
    if (!container) return;
    const list = mState.anomalies || [];
    if (list.length === 0) {
        container.innerHTML = `<div class="m-sub-text">暂无异常记录。</div>`;
        return;
    }
    container.innerHTML = list.map(a => `
        <div class="m-anom-item">
            <div class="m-row-between" style="margin-bottom:4px;">
                <span style="font-weight:700; color:#fca5a5;">${escapeHtml(a.tool_name)}</span>
                <span class="m-tag danger">${escapeHtml(a.anomaly_type)}</span>
            </div>
            <div class="m-sub-text">${escapeHtml(a.summary)}</div>
            <div class="m-sub-text" style="font-size:10.5px; margin-top:4px; color:var(--text-muted);">
                ${escapeHtml(a.timestamp)} · 耗时 ${Math.round(a.runtime_seconds || 0)}s
            </div>
        </div>
    `).join("");
}

async function mobileClearAnomalies() {
    const ok = await showMobileConfirm("清空异常记录", "确认清空所有历史异常报告吗？", "清空");
    if (!ok) return;
    try {
        await mApiCall("/api/anomalies/clear", "POST");
        mState.anomalies = [];
        renderMobileOverviewDynamic();
        renderMobileAnomalies();
        showMobileToast("已清空异常记录", "#10b981");
    } catch (e) {
        showMobileToast(e.message, "#ef4444");
    }
}

function renderMobileHistory() {
    const container = document.getElementById("mHistoryList");
    if (!container) return;
    const hist = (mState.history || []).slice(0, 25);
    if (hist.length === 0) {
        container.innerHTML = `<div class="m-sub-text">暂无运行历史。</div>`;
        return;
    }
    container.innerHTML = hist.map(h => {
        const st = h.status || "unknown";
        const tagCls = st === "completed" ? "active" : (st === "running" ? "primary" : "danger");
        return `
        <div class="m-hist-item">
            <div class="m-row-between">
                <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-weight:700; font-size:12.5px;">${escapeHtml(h.tool_name)}</span>
                        <span class="m-tag ${tagCls}">${escapeHtml(st)}</span>
                    </div>
                    <div class="m-sub-text" style="font-size:11px; margin-top:2px;">
                        ${escapeHtml(h.start_time || "-")} · 耗时 ${Math.round(h.duration_seconds || 0)}s
                    </div>
                </div>
                <button class="m-btn m-btn-xs" onclick="openMobileHistoryLog('${escapeHtml(h.run_id)}')">日志</button>
            </div>
        </div>`;
    }).join("");
}

async function openMobileHistoryLog(runId) {
    try {
        const res = await mApiCall(`/api/history/${encodeURIComponent(runId)}/log`);
        const title = document.getElementById("mLogModalTitle");
        const pre = document.getElementById("mLogModalPre");
        const bd = document.getElementById("mLogModalBackdrop");
        if (title) title.textContent = `${res.tool_name || "运行"} (${res.status || "-"})`;
        if (pre) pre.textContent = res.content || "[无日志内容]";
        if (bd) bd.classList.add("open");
    } catch (e) {
        showMobileToast("读取日志失败: " + e.message, "#ef4444");
    }
}

function closeMobileLogModal() {
    document.getElementById("mLogModalBackdrop")?.classList.remove("open");
}

// -------------------------------------------------------------------------
// 定时计划与书签节点管理
// -------------------------------------------------------------------------
function renderMobileSchedules() {
    const container = document.getElementById("mSchedulesList");
    const countTag = document.getElementById("mSchedCountTag");
    if (!container) return;

    const schedules = mState.config.schedules || [];
    const queues = mState.config.queues || [];
    const tools = mState.config.tools || [];
    const schedStates = mState.schedule_states || {};

    if (countTag) countTag.textContent = `${schedules.length} 项`;
    if (schedules.length === 0) {
        container.innerHTML = `<div class="m-sub-text">暂无定时计划。</div>`;
        return;
    }

    container.innerHTML = schedules.map((s, idx) => {
        const runState = schedStates[s.id] || null;
        const modeTxt = s.schedule_mode === "daily" ? `每日 ${escapeHtml(s.daily_time)}` : `每 ${s.interval_minutes} 分`;
        let targetName = "日常任务序列";
        if (s.target_type === "tool") {
            const mt = tools.find(t => t.id === s.target_id);
            targetName = mt ? mt.name : "单个脚本";
        } else {
            const mq = queues.find(q => q.id === s.target_id);
            if (mq && mq.name) targetName = mq.name;
        }
        const postTxt = POST_ACTION_LABELS[s.post_action || "none"] || "无动作";
        const isDangerAct = s.post_action === "system_shutdown" || s.post_action === "exit_gab";

        return `
        <div class="m-sched-item ${runState ? "is-running" : ""}">
            <div class="m-row-between m-sched-head">
                <div class="m-sched-title-wrap">
                    <div class="m-sched-title">${escapeHtml(s.name)}</div>
                    <div class="m-sub-text m-sched-sub">
                        ${modeTxt} · ${escapeHtml(targetName)}
                    </div>
                </div>
                <label class="m-switch">
                    <input type="checkbox" ${s.enabled ? "checked" : ""} onchange="toggleMobileSchedule(${idx}, this.checked)">
                    <span class="m-switch-slider"></span>
                </label>
            </div>
            <div class="m-row-between">
                <div class="m-inline-actions m-sched-tags">
                    ${runState ? `<span class="m-tag primary">${escapeHtml(runState.phase_label || "运行中")}</span>` : ""}
                    <span class="m-tag ${isDangerAct ? "danger" : ""}">结束后：${escapeHtml(postTxt)}</span>
                    ${s.sync_to_windows ? `<span class="m-tag active">Win 托管</span>` : ""}
                </div>
                ${runState
                    ? `<button class="m-btn m-btn-danger m-btn-xs" onclick="stopMobileSchedule('${escapeHtml(s.id)}')">中止计划</button>`
                    : `<button class="m-btn m-btn-primary m-btn-xs" onclick="triggerMobileSchedule(${idx})">立即触发</button>`
                }
            </div>
        </div>`;
    }).join("");
}

async function stopMobileSchedule(schedId) {
    try {
        const res = await mApiCall(`/api/schedules/${encodeURIComponent(schedId)}/stop`, "POST");
        showMobileToast(res.message || "已发送中止指令", res.success ? "#ef4444" : "#f59e0b");
        manualRefreshAll();
    } catch (e) {
        showMobileToast("中止失败: " + e.message, "#ef4444");
    }
}

async function toggleMobileSchedule(idx, enabled) {
    const sched = (mState.config.schedules || [])[idx];
    if (!sched) return;
    sched.enabled = Boolean(enabled);
    try {
        await mApiCall("/api/schedules", "POST", sched);
        renderMobileOverviewDynamic();
        renderMobileSchedules();
        showMobileToast(enabled ? `已启用计划 [${sched.name}]` : `已停用计划 [${sched.name}]`, "#10b981");
    } catch (e) {
        showMobileToast("更新计划失败: " + e.message, "#ef4444");
    }
}

async function triggerMobileSchedule(idx) {
    const sched = (mState.config.schedules || [])[idx];
    if (!sched) return;
    const postTxt = POST_ACTION_LABELS[sched.post_action || "none"] || "无动作";
    const ok = await showMobileConfirm(
        "立即触发定时计划",
        `将立即执行计划【${sched.name}】（完成后预设动作：${postTxt}），确认继续？`,
        "立即触发",
        sched.post_action === "system_shutdown" || sched.post_action === "exit_gab"
    );
    if (!ok) return;
    try {
        const res = await mApiCall(`/api/schedules/${encodeURIComponent(sched.id)}/trigger`, "POST");
        if (res && res.success) {
            showMobileToast(res.message || "已触发定时计划", "#10b981");
            manualRefreshAll();
        } else {
            showMobileToast(res?.error || "触发失败", "#ef4444");
        }
    } catch (e) {
        showMobileToast("触发失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 远程连接书签管理
// -------------------------------------------------------------------------
function loadBookmarks() {
    try {
        const list = JSON.parse(localStorage.getItem(BOOKMARK_STORAGE_KEY) || "[]");
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
}

function saveBookmarkAutomatically(originUrl, label) {
    if (!originUrl) return;
    const list = loadBookmarks();
    if (!list.some(item => item.url === originUrl)) {
        list.unshift({ url: originUrl, label: label || originUrl });
        try {
            localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(list.slice(0, 8)));
        } catch (e) {}
    }
}

function renderBookmarks() {
    const container = document.getElementById("mBookmarksList");
    if (!container) return;
    const list = loadBookmarks();
    if (list.length === 0) {
        container.innerHTML = `<div class="m-sub-text">暂无保存的节点地址。</div>`;
        return;
    }
    container.innerHTML = list.map((b, idx) => {
        const isCurrent = b.url === window.location.origin;
        return `
        <div class="m-sched-item">
            <div class="m-row-between">
                <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-weight:700; font-size:12.5px;">${escapeHtml(b.label)}</span>
                        ${isCurrent ? `<span class="m-tag active">当前</span>` : ""}
                    </div>
                    <div class="m-sub-text" style="font-size:11px; word-break:break-all;">${escapeHtml(b.url)}/m</div>
                </div>
                <div class="m-inline-actions">
                    ${isCurrent ? "" : `<button class="m-btn m-btn-primary m-btn-xs" onclick="jumpToBookmark('${escapeHtml(b.url)}')">切换</button>`}
                    <button class="m-btn m-btn-xs" onclick="removeBookmark(${idx})">删</button>
                </div>
            </div>
        </div>`;
    }).join("");
}

function jumpToBookmark(baseUrl) {
    const clean = String(baseUrl || "").replace(/\/+$/, "");
    if (!clean) return;
    window.location.href = `${clean}/m`;
}

function removeBookmark(idx) {
    const list = loadBookmarks();
    list.splice(idx, 1);
    localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(list));
    renderBookmarks();
}

function promptSaveCurrentOrCustomEndpoint() {
    const titleEl = document.getElementById("mSheetTitle");
    const bodyEl = document.getElementById("mSheetBody");
    const bd = document.getElementById("mSheetBackdrop");
    if (!titleEl || !bodyEl || !bd) return;
    titleEl.textContent = "添加远程连接节点";
    bodyEl.innerHTML = `
        <div class="m-stack-sm">
            <div class="m-sub-text">输入 PC 端 GAB 的局域网或 Tailscale / FRP 地址（例如 http://192.168.1.97:8765）</div>
            <input id="mNewBmLabel" class="m-input" placeholder="节点备注 (如 家里电脑 / 外出Tailscale)">
            <input id="mNewBmUrl" class="m-input" placeholder="地址 (如 http://100.x.x.x:8765)">
            <button class="m-btn m-btn-primary" onclick="confirmSaveBookmark()">保存节点</button>
        </div>
    `;
    bd.classList.add("open");
}

function confirmSaveBookmark() {
    const label = (document.getElementById("mNewBmLabel")?.value || "").trim() || "远程节点";
    let url = (document.getElementById("mNewBmUrl")?.value || "").trim().replace(/\/+$/, "");
    if (!url) {
        showMobileToast("请填写连接地址", "#f59e0b");
        return;
    }
    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
    url = url.replace(/\/(m|mobile)$/i, "");
    const list = loadBookmarks().filter(x => x.url !== url);
    list.unshift({ label, url });
    localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(list.slice(0, 8)));
    closeMobileSheet();
    renderBookmarks();
    showMobileToast("节点书签已保存", "#10b981");
}

// -------------------------------------------------------------------------
// 通用底部选择抽屉 & 确认框
// -------------------------------------------------------------------------
function openMobileSheetPicker(title, options, currentVal, onPick) {
    const titleEl = document.getElementById("mSheetTitle");
    const bodyEl = document.getElementById("mSheetBody");
    const bd = document.getElementById("mSheetBackdrop");
    if (!titleEl || !bodyEl || !bd) return;

    titleEl.textContent = title;
    bodyEl.innerHTML = options.map(opt => {
        const act = String(opt.value) === String(currentVal);
        return `
        <div class="m-sheet-opt ${act ? "active" : ""}" data-val="${escapeHtml(String(opt.value))}">
            <span>${escapeHtml(opt.label)}</span>
            ${act ? `<span>已选</span>` : ""}
        </div>`;
    }).join("");

    bodyEl.querySelectorAll(".m-sheet-opt").forEach(el => {
        el.onclick = () => {
            const val = el.getAttribute("data-val") || "";
            closeMobileSheet();
            if (typeof onPick === "function") onPick(val);
        };
    });
    bd.classList.add("open");
}

function closeMobileSheet() {
    document.getElementById("mSheetBackdrop")?.classList.remove("open");
}

function showMobileConfirm(title, message, confirmText = "确认", isDanger = true) {
    return new Promise((resolve) => {
        mConfirmResolver = resolve;
        const tEl = document.getElementById("mConfirmTitle");
        const mEl = document.getElementById("mConfirmMsg");
        const okBtn = document.getElementById("mConfirmOkBtn");
        const bd = document.getElementById("mConfirmBackdrop");
        if (tEl) tEl.textContent = title;
        if (mEl) mEl.textContent = message;
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = isDanger ? "m-btn m-btn-danger m-flex-1" : "m-btn m-btn-primary m-flex-1";
        }
        if (bd) bd.classList.add("open");
    });
}

function resolveMobileConfirm(result) {
    document.getElementById("mConfirmBackdrop")?.classList.remove("open");
    if (mConfirmResolver) {
        const fn = mConfirmResolver;
        mConfirmResolver = null;
        fn(Boolean(result));
    }
}

