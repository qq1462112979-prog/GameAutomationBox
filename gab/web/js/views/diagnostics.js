import { appState, uiState, GAB_STORAGE_KEYS, collapseMemory, saveCollapseMemory, isCollapsed, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { mountGabSelect, getGabSelectVal, setGabSelectVal } from "../ui/select.js";
import { animateTabEnter } from "../ui/motion.js";
import { renderHeaderAndBadges } from "./dashboard.js";
import { renderToolsGrid, refreshProcessStatus } from "./tools.js";

export function toggleRightSidebar() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (!sb) return;
    const collapsed = sb.classList.toggle("collapsed");
    localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED, collapsed ? "1" : "0");
}

export function toggleRightSidebarWidth() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (!sb) return;
    const isWide = sb.classList.toggle("wide-mode");
    localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_WIDE, isWide ? "1" : "0");
}

export function switchRightFilter(mode, isUserAction = true) {
    const validModes = ["all", "procs", "monitor", "diagnostics"];
    if (!validModes.includes(mode)) mode = "all";
    const wasActive = document.getElementById(`rtab_${mode}`)?.classList.contains("active");
    if (isUserAction) {
        localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_TAB, mode);
    }
    validModes.forEach(m => {
        const btn = document.getElementById(`rtab_${m}`);
        if (btn) btn.classList.toggle("active", m === mode);
    });
    const visibleCards = [];
    document.querySelectorAll("#rightMonitorSidebar [data-rgroup]").forEach(card => {
        const groups = (card.getAttribute("data-rgroup") || "").split(/\s+/).filter(Boolean);
        if (mode === "all" || groups.includes(mode)) {
            card.style.display = "block";
            visibleCards.push(card);
        } else {
            card.style.display = "none";
        }
    });
    if (isUserAction && !wasActive && visibleCards.length > 0) {
        animateTabEnter(visibleCards);
    }
    // 仅在用户显式点击切换且未特意记忆收起时展开对应核心卡片
    if (mode === "procs") {
        if (isUserAction && collapseMemory["rcard_processes"] === undefined) {
            setCollapsibleState("rcard_cockpit", false);
            setCollapsibleState("rcard_processes", false);
        }
        refreshProcessStatus();
    } else if (mode === "monitor") {
        if (isUserAction && collapseMemory["rcard_terminal"] === undefined) {
            setCollapsibleState("rcard_cockpit", false);
            setCollapsibleState("rcard_terminal", false);
        }
    } else if (mode === "diagnostics") {
        if (isUserAction && collapseMemory["rcard_anomalies"] === undefined) {
            setCollapsibleState("rcard_anomalies", false);
        }
    }
}

export function initRightSidebarState() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (sb) {
        if (localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED) === "1") {
            sb.classList.add("collapsed");
        }
        if (localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_WIDE) === "1") {
            sb.classList.add("wide-mode");
        }
    }
    const savedRightTab = localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_TAB) || "all";
    switchRightFilter(savedRightTab, false);
}

export function focusRightSection(target) {
    const sb = document.getElementById("rightMonitorSidebar");
    if (sb && sb.classList.contains("collapsed")) {
        sb.classList.remove("collapsed");
        localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED, "0");
    }
    if (target === "terminal") {
        switchRightFilter("all", true);
        setCollapsibleState("rcard_terminal", false);
        document.getElementById("rcard_terminal")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (target === "diagnostics") {
        switchRightFilter("all", true);
        setCollapsibleState("rcard_anomalies", false);
        document.getElementById("rcard_anomalies")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
}


export function isAutoScrollEnabled() {
    const chk = document.getElementById("chkTerminalAutoScroll");
    return chk ? chk.checked : true;
}

export function renderTerminalSelectors() {
    const filterSel = document.getElementById("terminalFilterSelect");
    const stdinSel = document.getElementById("stdinTargetSelect");
    if (!filterSel || !stdinSel) return;
    const prevFilter = getGabSelectVal("terminalFilterSelect") || "all";
    const prevStdin = getGabSelectVal("stdinTargetSelect") || "";
    const tools = appState.config.tools || [];

    const filterOpts = [
        { value: "all", label: "全部工具" },
        { value: "__gab__", label: "GAB" },
        ...tools.map(t => ({ value: t.name, label: t.name }))
    ];
    mountGabSelect("terminalFilterSelect", filterOpts, prevFilter, () => renderTerminalLogs());

    const stdinOpts = tools.length > 0
        ? tools.map(t => ({ value: t.id, label: t.name }))
        : [{ value: "", label: "无可用脚本" }];
    mountGabSelect("stdinTargetSelect", stdinOpts, prevStdin || stdinOpts[0].value);
}

export function matchesTerminalFilter(line, filterVal) {
    if (!filterVal || filterVal === "all") return true;
    const text = String(line || "");
    if (filterVal === "__gab__") {
        return text.includes("[GAB系统]") || text.includes("[模拟器控制]") || text.includes("[GAB]");
    }
    return text.includes(`[${filterVal}]`);
}

const MAX_TERMINAL_DOM_LINES = 500;

export function renderTerminalLogs() {
    const box = document.getElementById("terminalBox");
    if (!box) return;
    const filterVal = getGabSelectVal("terminalFilterSelect") || "all";
    const lines = appState.logs || [];
    const filtered = lines.filter(l => matchesTerminalFilter(l, filterVal));
    const visible = filtered.length > MAX_TERMINAL_DOM_LINES
        ? filtered.slice(-MAX_TERMINAL_DOM_LINES)
        : filtered;

    box.innerHTML = visible.map(formatLogLineHtml).join("\n");
    if (isAutoScrollEnabled()) {
        box.scrollTop = box.scrollHeight;
    }
}

export function appendSingleLogLine(line) {
    const filterSel = document.getElementById("terminalFilterSelect");
    if (!filterSel) return;
    const filterVal = getGabSelectVal("terminalFilterSelect") || "all";
    if (!matchesTerminalFilter(line, filterVal)) return;
    const box = document.getElementById("terminalBox");
    if (!box) return;
    const div = document.createElement("div");
    div.innerHTML = formatLogLineHtml(line);
    box.appendChild(div);
    while (box.children.length > MAX_TERMINAL_DOM_LINES && box.firstElementChild) {
        box.removeChild(box.firstElementChild);
    }
    if (isAutoScrollEnabled()) {
        box.scrollTop = box.scrollHeight;
    }
}

export function formatLogLineHtml(line) {
    const safe = escapeHtml(line);
    if (line.includes("告警") || line.includes("异常") || line.includes("失败") || line.includes("Error") || line.includes("闪退")) {
        return `<span class="log-line-error">${safe}</span>`;
    }
    if (line.includes("Watchdog") || line.includes("等待")) {
        return `<span class="log-line-warn">${safe}</span>`;
    }
    if (line.includes("顺利完成") || line.includes("执行完毕") || line.includes("成功")) {
        return `<span class="log-line-ok">${safe}</span>`;
    }
    if (line.includes("[GAB系统]") || line.includes("[模拟器控制]")) {
        return `<span class="log-line-sys">${safe}</span>`;
    }
    return `<span>${safe}</span>`;
}

export async function clearTerminalLogs() {
    await apiCall("/api/logs/clear", "POST");
    appState.logs = [];
    renderTerminalLogs();
}

export async function sendStdinCommand() {
    const toolId = getGabSelectVal("stdinTargetSelect");
    const input = document.getElementById("stdinInput");
    const text = input.value;
    if (!toolId) return;
    try {
        const res = await apiCall(`/api/tools/${toolId}/stdin`, "POST", { text });
        if (res.success) {
            input.value = "";
        } else {
            showToast(res.error || "发送失败", "#ef4444");
        }
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 战术扁平组件辅助函数
// -------------------------------------------------------------------------
export function selectTacticalPill(groupId, val) {
    const group = document.getElementById(groupId);
    if (!group) return;
    group.setAttribute("data-val", val);
    const pills = group.querySelectorAll(".tactical-pill");
    pills.forEach(p => {
        p.classList.toggle("active", p.getAttribute("data-val") === val);
    });
}

// 异常诊断报告 (位于右侧监控侧栏，纯监控只读显示)
export function renderAnomaliesOnly() {
    const anomContainer = document.getElementById("anomalyListContainer");
    if (!anomContainer) return;
    const anomalies = appState.anomalies || [];

    const anomHeaderTag = document.getElementById("anomalyHeaderTag");
    if (anomHeaderTag) {
        anomHeaderTag.textContent = `${anomalies.length} 异常`;
        anomHeaderTag.className = anomalies.length > 0 ? "tag tag-danger" : "tag tag-active";
    }

    if (collapseMemory["rcard_anomalies"] === undefined) {
        const rcardAnom = document.getElementById("rcard_anomalies");
        if (rcardAnom) {
            rcardAnom.classList.toggle("is-collapsed", anomalies.length === 0);
        }
    }

    if (anomalies.length === 0) {
        anomContainer.innerHTML = `<div class="diag-empty-box">运行平稳，暂无异常报告。</div>`;
        return;
    }

    anomContainer.innerHTML = anomalies.map((a, aIdx) => {
        const anomSubId = `anom_item_${a.id || aIdx}`;
        const anomCollapsed = isCollapsed(anomSubId, aIdx > 0);

        return `
        <div id="${anomSubId}" class="collapsible-sub ${anomCollapsed ? 'is-collapsed' : ''} diag-danger-box">
            <div class="collapsible-sub-header" onclick="toggleCollapsible('${anomSubId}')">
                <div class="flex-row gap-sm min-w-0">
                    ${ICONS.chevron}
                    <span class="tag tag-danger">${escapeHtml(a.anomaly_type)}</span>
                    <b class="text-primary-ellipsis">${escapeHtml(a.tool_name)}</b>
                </div>
                <span class="text-sub-xs u-shrink-0">${escapeHtml(a.timestamp)}</span>
            </div>
            <div class="collapsible-sub-body text-sm">
                <div class="u-mb-2 lh-snug">
                    <b>诊断摘要</b>：${escapeHtml(a.summary)}<br>
                    <span class="text-sub">运行时长: ${a.runtime_seconds}s · 退出码: ${a.exit_code ?? "N/A"} · 处置: ${escapeHtml(a.policy_taken)}</span>
                </div>
                <details class="text-sub-115">
                    <summary class="u-pointer text-primary-link">查看日志快照</summary>
                    <pre class="diag-err-pre">${escapeHtml((a.tail_logs || []).join("\n"))}</pre>
                </details>
            </div>
        </div>`;
    }).join("");
}

export async function clearAllAnomalies() {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "清空异常记录",
            message: "确定要清空所有历史异常诊断记录吗？",
            confirmText: "清空",
            isDanger: true
        });
        if (!ok) return;
    }
    await apiCall("/api/anomalies/clear", "POST");
    showToast("已清空异常诊断记录", "#10b981");
    refreshState();
}

// -------------------------------------------------------------------------
// 版本更新辅助函数
// -------------------------------------------------------------------------
export async function checkSingleToolUpdate(toolId) {
    showToast("正在连接远端检测版本信息...", "#3b82f6");
    try {
        const res = await apiCall(`/api/tools/${toolId}/check-update`, "POST");
        if (res.error) {
            showToast(`[${res.tool_name}] 检测更新失败: ${res.error}`, "#ef4444");
        } else if (res.has_update) {
            showToast(`发现新版本！[${res.tool_name}] 最新版本: ${res.latest_version}`, "#10b981");
        } else {
            showToast(`[${res.tool_name}] 检测完成，已是最新 (${res.latest_version})`, "#3b82f6");
        }
        refreshState();
    } catch (e) {
        showToast("检测更新失败: " + e.message, "#ef4444");
    }
}

// 进行中的更新轮询定时器: toolId -> intervalId
export const activeUpdatePollers = {};

export async function executeSingleToolUpdate(toolId) {
    const btn = document.getElementById(`btn_tool_upd_${toolId}`);
    const statusEl = document.getElementById(`tool_upd_status_${toolId}`);

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `${ICONS.download}<span>准备中...</span>`;
    }
    if (statusEl) {
        statusEl.style.display = "inline-block";
        statusEl.style.color = "var(--c-active)";
        statusEl.textContent = "正在排查进程并初始化下载...";
    }

    try {
        const res = await apiCall(`/api/tools/${toolId}/execute-update`, "POST");
        if (!res.success && res.status !== "started") {
            showToast(res.error || "启动更新未完成", "#ef4444");
            if (statusEl) statusEl.textContent = res.error || "更新启动失败";
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `${ICONS.download}<span>更新</span>`;
            }
            return;
        }

        showToast(res.message || "已在后台启动自动更新下载任务", "#3b82f6");

        // 启动轮询更新进度
        if (activeUpdatePollers[toolId]) {
            clearInterval(activeUpdatePollers[toolId]);
        }

        let pollErrorCount = 0;
        const stopUpdatePoller = () => {
            if (activeUpdatePollers[toolId]) {
                clearInterval(activeUpdatePollers[toolId]);
                delete activeUpdatePollers[toolId];
            }
        };

        activeUpdatePollers[toolId] = setInterval(async () => {
            try {
                const prog = await apiCall(`/api/tools/${toolId}/update-progress`, "GET");
                pollErrorCount = 0;
                const curBtn = document.getElementById(`btn_tool_upd_${toolId}`);
                const curStatus = document.getElementById(`tool_upd_status_${toolId}`);

                if (prog.status === "downloading") {
                    const text = `下载中 ${prog.percent}% (${prog.speed_str || ""})`;
                    if (curStatus) curStatus.textContent = text;
                    if (curBtn) curBtn.innerHTML = `${ICONS.download}<span>${prog.percent}%</span>`;
                } else if (prog.status === "extracting") {
                    if (curStatus) curStatus.textContent = "解压并覆盖安装中...";
                    if (curBtn) curBtn.innerHTML = `${ICONS.download}<span>安装中</span>`;
                } else if (prog.status === "completed") {
                    stopUpdatePoller();
                    if (curStatus) {
                        curStatus.style.color = "#10b981";
                        curStatus.textContent = "更新成功！";
                    }
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    showToast(prog.message || "更新成功完成！", "#10b981");
                    refreshState();
                    setTimeout(() => {
                        if (curStatus) curStatus.style.display = "none";
                    }, 4000);
                } else if (prog.status === "failed") {
                    stopUpdatePoller();
                    if (curStatus) {
                        curStatus.style.color = "#ef4444";
                        curStatus.textContent = prog.error || "更新失败";
                    }
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    showToast(prog.error || "更新失败", "#ef4444");
                } else if (prog.status === "idle" || prog.status === "unknown") {
                    stopUpdatePoller();
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    if (curStatus) curStatus.style.display = "none";
                }
            } catch (err) {
                pollErrorCount += 1;
                console.warn("查询更新进度失败", err);
                if (pollErrorCount >= 5) {
                    stopUpdatePoller();
                    const curBtn = document.getElementById(`btn_tool_upd_${toolId}`);
                    const curStatus = document.getElementById(`tool_upd_status_${toolId}`);
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    if (curStatus) {
                        curStatus.style.color = "#ef4444";
                        curStatus.textContent = "查询更新进度超时";
                    }
                }
            }
        }, 1000);

    } catch (e) {
        showToast("执行更新失败: " + e.message, "#ef4444");
        if (statusEl) statusEl.textContent = "更新请求出错";
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `${ICONS.download}<span>更新</span>`;
        }
    }
}

export async function checkAllToolsUpdate() {
    const tools = appState.config.tools || [];
    for (const t of tools) {
        await checkSingleToolUpdate(t.id);
    }
}
