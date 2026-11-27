// GameAutomationBox (GAB) - 移动控制台终端日志、异常历史、定时计划与弹窗抽屉
import {
    BOOKMARK_STORAGE_KEY,
    escapeHtml,
    mApiCall,
    mSession,
    mState,
    mobileHooks,
    POST_ACTION_LABELS,
    showMobileToast,
} from "./js/mobile_state.js";
import { formatScheduleCycleSummary } from "./js/shared/formatters.js";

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
    if (mSession.termFilter === "all") return true;
    const text = String(line || "");
    if (mSession.termFilter === "__gab__") {
        return text.includes("[GAB系统]") || text.includes("[模拟器控制]") || text.includes("[GAB]");
    }
    return text.includes(`[${mSession.termFilter}]`);
}

export function renderMobileLogs() {
    const box = document.getElementById("mTerminalBox");
    if (!box) return;
    const logs = (mState.logs || []).filter(lineMatchesFilter);
    const slice = logs.slice(-400);
    box.innerHTML = slice.map(line => `<div class="m-log-line ${classifyLogLine(line)}">${escapeHtml(line)}</div>`).join("");
    scrollMobileLogsToBottom();
}

export function appendMobileLogLine(line) {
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

export function scrollMobileLogsToBottom() {
    const chk = document.getElementById("mChkAutoScroll");
    const box = document.getElementById("mTerminalBox");
    if (box && (!chk || chk.checked)) {
        box.scrollTop = box.scrollHeight;
    }
}

export function openMobileTerminalFilterPicker() {
    const tools = mState.config.tools || [];
    const opts = [
        { value: "all", label: "全部输出" },
        { value: "__gab__", label: "GAB" },
        ...tools.map(t => ({ value: t.name, label: t.name }))
    ];
    openMobileSheetPicker("筛选终端日志来源", opts, mSession.termFilter, (val) => {
        mSession.termFilter = val;
        const matched = opts.find(o => o.value === val);
        const lbl = document.getElementById("mTermFilterLabel");
        if (lbl) lbl.textContent = matched ? matched.label : "全部输出";
        renderMobileLogs();
    });
}

export function syncMobileStdinTargetLabel() {
    const tools = mState.config.tools || [];
    const runningIds = Object.keys(mState.running_tools || {});
    if (!mSession.stdinTargetId || !tools.some(t => t.id === mSession.stdinTargetId)) {
        mSession.stdinTargetId = runningIds[0] || (tools[0]?.id || "");
    }
    const matched = tools.find(t => t.id === mSession.stdinTargetId);
    const lbl = document.getElementById("mStdinTargetLabel");
    if (lbl) lbl.textContent = matched ? matched.name : "无目标";
}

export function openMobileStdinTargetPicker() {
    const tools = mState.config.tools || [];
    if (tools.length === 0) return;
    const opts = tools.map(t => ({ value: t.id, label: t.name }));
    openMobileSheetPicker("选择交互指令目标脚本", opts, mSession.stdinTargetId, (val) => {
        mSession.stdinTargetId = val;
        syncMobileStdinTargetLabel();
    });
}

export async function mobileClearLogs() {
    try {
        await mApiCall("/api/logs/clear", "POST");
        mState.logs = [];
        renderMobileLogs();
    } catch (e) {
        showMobileToast("清空失败: " + e.message, "#ef4444");
    }
}

export async function mobileSendStdin() {
    const input = document.getElementById("mStdinInput");
    const text = input?.value || "";
    if (!mSession.stdinTargetId) {
        showMobileToast("未选择目标脚本", "#f59e0b");
        return;
    }
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(mSession.stdinTargetId)}/stdin`, "POST", { text });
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

export function renderMobileAnomalies() {
    const container = document.getElementById("mAnomalyList");
    if (!container) return;
    const list = mState.anomalies || [];
    if (list.length === 0) {
        container.innerHTML = `<div class="m-sub-text">暂无异常记录。</div>`;
        return;
    }
    container.innerHTML = list.map(a => `
        <div class="m-anom-item">
            <div class="m-row-between m-mb-1">
                <span class="m-text-danger-bold">${escapeHtml(a.tool_name)}</span>
                <span class="m-tag danger">${escapeHtml(a.anomaly_type)}</span>
            </div>
            <div class="m-sub-text">${escapeHtml(a.summary)}</div>
            <div class="m-sub-text m-hint-xs">
                ${escapeHtml(a.timestamp)} · 耗时 ${Math.round(a.runtime_seconds || 0)}s
            </div>
        </div>
    `).join("");
}

export async function mobileClearAnomalies() {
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

export function renderMobileHistory() {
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
                <div class="u-min-w-0">
                    <div class="m-flex-row">
                        <span class="m-title-sm">${escapeHtml(h.tool_name)}</span>
                        <span class="m-tag ${tagCls}">${escapeHtml(st)}</span>
                    </div>
                    <div class="m-sub-text m-sub-xs">
                        ${escapeHtml(h.start_time || "-")} · 耗时 ${Math.round(h.duration_seconds || 0)}s
                    </div>
                </div>
                <button class="m-btn m-btn-xs" onclick="openMobileHistoryLog('${escapeHtml(h.run_id)}')">日志</button>
            </div>
        </div>`;
    }).join("");
}

export async function openMobileHistoryLog(runId) {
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

export function closeMobileLogModal() {
    document.getElementById("mLogModalBackdrop")?.classList.remove("open");
}

// -------------------------------------------------------------------------
// 定时计划与书签节点管理
// -------------------------------------------------------------------------
export function renderMobileSchedules() {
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
        const modeTxt = formatScheduleCycleSummary(s);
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

export async function stopMobileSchedule(schedId) {
    try {
        const res = await mApiCall(`/api/schedules/${encodeURIComponent(schedId)}/stop`, "POST");
        showMobileToast(res.message || "已发送中止指令", res.success ? "#ef4444" : "#f59e0b");
        mobileHooks.manualRefreshAll();
    } catch (e) {
        showMobileToast("中止失败: " + e.message, "#ef4444");
    }
}

export async function toggleMobileSchedule(idx, enabled) {
    const sched = (mState.config.schedules || [])[idx];
    if (!sched) return;
    sched.enabled = Boolean(enabled);
    try {
        await mApiCall("/api/schedules", "POST", sched);
        if (typeof window.renderMobileOverviewDynamic === "function") {
            window.renderMobileOverviewDynamic();
        }
        renderMobileSchedules();
        showMobileToast(enabled ? `已启用计划 [${sched.name}]` : `已停用计划 [${sched.name}]`, "#10b981");
    } catch (e) {
        showMobileToast("更新计划失败: " + e.message, "#ef4444");
    }
}

export async function triggerMobileSchedule(idx) {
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
            mobileHooks.manualRefreshAll();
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

export function saveBookmarkAutomatically(originUrl, label) {
    if (!originUrl) return;
    const list = loadBookmarks();
    if (!list.some(item => item.url === originUrl)) {
        list.unshift({ url: originUrl, label: label || originUrl });
        try {
            localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(list.slice(0, 8)));
        } catch (e) {}
    }
}

export function renderBookmarks() {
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
                <div class="u-min-w-0">
                    <div class="m-flex-row">
                        <span class="m-title-sm">${escapeHtml(b.label)}</span>
                        ${isCurrent ? `<span class="m-tag active">当前</span>` : ""}
                    </div>
                    <div class="m-sub-text m-mono-wrap">${escapeHtml(b.url)}/m</div>
                </div>
                <div class="m-inline-actions">
                    ${isCurrent ? "" : `<button class="m-btn m-btn-primary m-btn-xs" data-url="${escapeHtml(b.url)}" onclick="jumpToBookmark(this.dataset.url)">切换</button>`}
                    <button class="m-btn m-btn-xs" onclick="removeBookmark(${idx})">删</button>
                </div>
            </div>
        </div>`;
    }).join("");
}

export function jumpToBookmark(baseUrl) {
    const clean = String(baseUrl || "").replace(/\/+$/, "");
    if (!clean) return;
    window.location.href = `${clean}/m`;
}

export function removeBookmark(idx) {
    const list = loadBookmarks();
    list.splice(idx, 1);
    localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(list));
    renderBookmarks();
}

export function promptSaveCurrentOrCustomEndpoint() {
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

export function confirmSaveBookmark() {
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
export function openMobileSheetPicker(title, options, currentVal, onPick) {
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

export function closeMobileSheet() {
    document.getElementById("mSheetBackdrop")?.classList.remove("open");
}

export function showMobileConfirm(title, message, confirmText = "确认", isDanger = true) {
    return new Promise((resolve) => {
        mSession.confirmResolver = resolve;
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

export function resolveMobileConfirm(result) {
    document.getElementById("mConfirmBackdrop")?.classList.remove("open");
    if (mSession.confirmResolver) {
        const fn = mSession.confirmResolver;
        mSession.confirmResolver = null;
        fn(Boolean(result));
    }
}

