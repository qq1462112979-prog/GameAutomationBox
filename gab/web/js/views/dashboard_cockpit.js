// 控制台顶部状态、实时驾驶舱 (Live Cockpit) 与历史运行记录视图
import { appState, uiState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import { escapeHtml, fmtSecClock, showToast, openModal } from "../core/utils.js";
import { getGabSelectVal } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { syncTabsTray } from "../ui/tabs_tray.js";
import { renderToolsGrid, refreshProcessStatus, stopSingleTool } from "./tools.js";
import { renderTerminalSelectors, renderTerminalLogs, renderAnomaliesOnly } from "./diagnostics.js";
import { renderSimpleWebuiView } from "./webui.js";
import { renderGlobalSettingsForm, refreshDisplayMetrics, refreshTrayStatus } from "./settings_modals.js";
import { renderPipeline, stopActiveQueue } from "./dashboard_pipeline.js";
import { renderSchedules, stopRunningSchedule } from "./dashboard_schedules.js";

export function switchView(viewName) {
    document.querySelectorAll(".nav-item").forEach(el => {
        el.classList.toggle("active", el.getAttribute("data-view") === viewName);
    });
    document.querySelectorAll(".view-panel").forEach(el => {
        el.classList.toggle("active", el.id === `view-${viewName}`);
    });
    if (viewName === "tools") {
        syncTabsTray("toolsTabsTray", false);
    }
    if (viewName === "settings") {
        refreshDisplayMetrics();
        refreshTrayStatus();
    }
    if (viewName === "webui") {
        renderSimpleWebuiView(true);
    }
}

export function renderAll() {
    renderHeaderAndBadges();
    renderLiveCockpit();
    renderPipeline();
    renderSchedules();
    renderHistoryTable();
    renderToolsGrid();
    renderSimpleWebuiView(false);
    renderTerminalSelectors();
    renderTerminalLogs();
    renderAnomaliesOnly();
    renderGlobalSettingsForm();
    refreshProcessStatus();
}

export function renderLiveCockpit() {
    const container = document.getElementById("liveCockpitContainer");
    const tag = document.getElementById("cockpitStateTag");
    if (!container) return;

    const runningMap = appState.running_tools || {};
    const items = Object.values(runningMap);
    const taskItems = items.filter(it => it?.run_kind !== "service");
    const serviceItems = items.filter(it => it?.run_kind === "service");
    const qState = appState.queue_state || {};
    const schedStates = Object.values(appState.schedule_states || {});
    const isQueueActive = Boolean(qState.running);
    const isSchedActive = schedStates.length > 0;

    if (tag) {
        if (taskItems.length > 0) {
            tag.textContent = `${taskItems.length} 任务运行`;
            tag.className = "tag tag-active";
        } else if (serviceItems.length > 0) {
            tag.textContent = `${serviceItems.length} 服务托管`;
            tag.className = "tag tag-service";
        } else if (isQueueActive || isSchedActive) {
            tag.textContent = qState.wait_remaining_seconds > 0 ? `等待 ${qState.wait_remaining_seconds}s` : "调度中";
            tag.className = "tag tag-primary";
        } else {
            tag.textContent = "待命";
            tag.className = "tag";
        }
    }

    const cardsHtml = [];

    if (isQueueActive && items.length === 0) {
        const waitRem = Number(qState.wait_remaining_seconds || 0);
        const waitTotal = Number(qState.wait_total_seconds || 0);
        const waitPct = waitTotal > 0 ? Math.min(100, Math.round(((waitTotal - waitRem) / waitTotal) * 100)) : 0;
        const stepNo = (qState.current_step_index ?? 0) + 1;
        const totalSteps = qState.total_steps || 1;
        const waitDesc = waitRem > 0
            ? `步间等待 ${waitRem}s · 下一项: ${qState.next_tool_name || "下一步"}`
            : `正在切换序列步骤 (${stepNo}/${totalSteps})...`;
        cardsHtml.push(`
        <div class="live-cockpit-item is-waiting">
            <div class="live-cockpit-head">
                <div class="live-cockpit-title">
                    <span class="live-dot-pulse"></span>
                    <span class="text-ellipsis">${escapeHtml(qState.queue_name || "任务序列")}</span>
                    <span class="tag tag-primary">步间缓冲</span>
                </div>
                <button class="btn btn-sm btn-danger live-cockpit-stop-btn" onclick="stopActiveQueue()">终止</button>
            </div>
            ${qState.schedule_name ? `<div class="live-cockpit-source">来源: 定时计划 · ${escapeHtml(qState.schedule_name)}</div>` : ""}
            <div class="live-cockpit-target">${escapeHtml(waitDesc)}</div>
            ${waitTotal > 0 ? `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>缓冲倒计时</span><span>${waitRem}s / ${waitTotal}s</span></div>
                <div class="live-meter-track"><div class="live-meter-fill" style="width:${waitPct}%;"></div></div>
            </div>` : ""}
        </div>`);
    } else if (!isQueueActive && items.length === 0 && isSchedActive) {
        schedStates.forEach(st => {
            cardsHtml.push(`
            <div class="live-cockpit-item is-waiting">
                <div class="live-cockpit-head">
                    <div class="live-cockpit-title">
                        <span class="live-dot-pulse"></span>
                        <span class="text-ellipsis">${escapeHtml(st.schedule_name || "定时计划")}</span>
                        <span class="tag tag-primary">${escapeHtml(st.phase_label || "执行中")}</span>
                    </div>
                    <button class="btn btn-sm btn-danger live-cockpit-stop-btn" onclick="stopRunningSchedule('${escapeHtml(st.schedule_id)}')">中止</button>
                </div>
                <div class="live-cockpit-target">目标: ${escapeHtml(st.current_tool_name || "计划收尾阶段")} · 启动于 ${escapeHtml(st.started_at || "-")}</div>
            </div>`);
        });
    }

    items.forEach(item => {
        const elapsed = Number(item.elapsed_seconds || 0);
        if (item.run_kind === "service") {
            const portPill = item.web_port ? `<span class="live-signal-pill ok">● 端口 :${item.web_port}</span>` : "";
            cardsHtml.push(`
            <div class="live-cockpit-item">
                <div class="live-cockpit-head">
                    <div class="live-cockpit-title">
                        <span class="text-ellipsis">${escapeHtml(item.tool_name)}</span>
                        <span class="tag tag-service">${escapeHtml(item.mode_label || "Web 服务托管")}</span>
                    </div>
                    <button class="btn btn-sm btn-danger live-cockpit-stop-btn" onclick="stopToolWebServiceFromWebui('${escapeHtml(item.tool_id)}')">停服</button>
                </div>
                <div class="live-cockpit-signals">
                    ${portPill}
                    <span class="live-signal-pill">日志: ${escapeHtml(item.log_channel_mode || "仅控制台")}</span>
                    <span class="live-signal-pill">PID: ${item.pid || "-"}</span>
                </div>
                <div class="live-meter-row">
                    <div class="live-meter-label"><span>服务已运行</span><span>${fmtSecClock(elapsed)}</span></div>
                </div>
            </div>`);
            return;
        }

        const idle = Number(item.idle_seconds || 0);
        const maxDur = Number(item.max_duration_seconds || 0);
        const maxIdle = Number(item.log_idle_limit_seconds || 0);

        const durPct = maxDur > 0 ? Math.min(100, Math.round((elapsed / maxDur) * 100)) : 0;
        const idlePct = maxIdle > 0 ? Math.min(100, Math.round((idle / maxIdle) * 100)) : 0;
        const durClass = durPct >= 85 ? "danger" : (durPct >= 65 ? "warn" : "");
        const idleClass = idlePct >= 80 ? "danger" : (idlePct >= 50 ? "warn" : "");

        let gamePill = `<span class="live-signal-pill">游戏: ${escapeHtml(item.game_status_label || "未绑")}</span>`;
        if (item.game_status_label === "重启/重连中" || item.game_status_label === "收尾确认中") {
            gamePill = `<span class="live-signal-pill warn">● ${escapeHtml(item.game_status_label)}</span>`;
        } else if (item.game_alive === true || item.game_status_label === "已完成" || item.game_status_label === "收尾中") {
            gamePill = `<span class="live-signal-pill ok">● ${escapeHtml(item.game_status_label || "游戏在线")}</span>`;
        } else if (item.game_alive === false) {
            gamePill = `<span class="live-signal-pill err">● ${escapeHtml(item.game_status_label || "游戏离线")}</span>`;
        }

        const retryTag = (item.max_attempts && item.max_attempts > 1)
            ? `<span class="tag tag-primary">第 ${item.attempt}/${item.max_attempts} 轮</span>`
            : "";

        const phaseTagClass = item.phase === "preparing"
            ? "tag tag-primary"
            : (item.phase === "finishing" ? "tag tag-warn" : "tag tag-active");

        const sourceHtml = (item.source_label && item.trigger_source !== "manual")
            ? `<div class="live-cockpit-source" title="${escapeHtml(item.source_label)}">来源: ${escapeHtml(item.source_label)}</div>`
            : "";

        const targetHtml = item.target_label
            ? `<div class="live-cockpit-target" title="${escapeHtml(item.target_label)}">目标: ${escapeHtml(item.target_label)}</div>`
            : "";

        cardsHtml.push(`
        <div class="live-cockpit-item">
            <div class="live-cockpit-head">
                <div class="live-cockpit-title">
                    <span class="text-ellipsis">${escapeHtml(item.tool_name)}</span>
                    <span class="${phaseTagClass}">${escapeHtml(item.mode_label || "直连")}</span>
                    ${retryTag}
                </div>
                <button class="btn btn-sm btn-danger live-cockpit-stop-btn" onclick="stopSingleTool('${escapeHtml(item.tool_id)}')">终止</button>
            </div>
            ${sourceHtml}
            ${targetHtml}
            <div class="live-cockpit-signals">
                ${gamePill}
                <span class="live-signal-pill">日志: ${escapeHtml(item.log_channel_mode || "仅控制台")}</span>
                <span class="live-signal-pill">PID: ${item.pid || "-"}</span>
            </div>
            ${maxDur > 0 ? `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>总耗时</span><span>${fmtSecClock(elapsed)} / ${fmtSecClock(maxDur)}</span></div>
                <div class="live-meter-track"><div class="live-meter-fill ${durClass}" style="width:${durPct}%;"></div></div>
            </div>` : `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>已运行</span><span>${fmtSecClock(elapsed)}</span></div>
            </div>`}
            ${maxIdle > 0 ? `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>日志静默</span><span>${fmtSecClock(idle)} / ${fmtSecClock(maxIdle)}</span></div>
                <div class="live-meter-track"><div class="live-meter-fill ${idleClass}" style="width:${idlePct}%;"></div></div>
            </div>` : ""}
        </div>`);
    });

    if (cardsHtml.length === 0) {
        container.innerHTML = `<div class="live-cockpit-empty">暂无运行中任务。</div>`;
        return;
    }

    container.innerHTML = cardsHtml.join("");
}

let pcShutdownTickTimer = null;

function ensurePcShutdownTicker() {
    if (pcShutdownTickTimer) return;
    pcShutdownTickTimer = setInterval(() => {
        const rem = Number(appState.shutdown_remaining_seconds || 0);
        if (rem > 0) {
            appState.shutdown_remaining_seconds = Math.max(0, rem - 1);
            renderPcShutdownBanner();
        } else {
            clearInterval(pcShutdownTickTimer);
            pcShutdownTickTimer = null;
        }
    }, 1000);
}

export function renderPcShutdownBanner() {
    const banner = document.getElementById("pcShutdownBanner");
    const txt = document.getElementById("pcShutdownText");
    if (!banner || !txt) return;
    const rem = Math.max(0, Number(appState.shutdown_remaining_seconds || 0));
    if (rem > 0) {
        banner.classList.remove("u-hidden");
        txt.textContent = `电脑将在 ${rem} 秒后自动关机`;
        ensurePcShutdownTicker();
    } else {
        banner.classList.add("u-hidden");
        if (pcShutdownTickTimer) {
            clearInterval(pcShutdownTickTimer);
            pcShutdownTickTimer = null;
        }
    }
}

export async function cancelShutdownFromPc() {
    try {
        const res = await apiCall("/api/system/cancel-shutdown", "POST");
        appState.shutdown_remaining_seconds = 0;
        renderPcShutdownBanner();
        showToast(res.message || "已取消系统自动关机", "#10b981");
    } catch (e) {
        showToast("取消关机失败: " + e.message, "#ef4444");
    }
}

export function renderHeaderAndBadges() {
    renderPcShutdownBanner();
    const tools = appState.config.tools || [];
    const runningCount = Object.values(appState.running_tools || {}).filter(it => it?.run_kind !== "service").length;
    const schedRunningCount = Object.keys(appState.schedule_states || {}).length;
    const activeScheds = (appState.config.schedules || []).filter(s => s.enabled).length;
    const anomalyCount = (appState.anomalies || []).length;

    const runBadge = document.getElementById("badgeRunningCount");
    if (runBadge) {
        runBadge.textContent = runningCount;
        runBadge.className = runningCount > 0 ? "nav-badge active-state" : "nav-badge";
    }

    const toolBadge = document.getElementById("badgeToolCount");
    if (toolBadge) toolBadge.textContent = tools.length;

    ["badgeAnomalyCount", "topAnomalyBadge", "railAnomalyBadge"].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = anomalyCount;
            el.className = anomalyCount > 0 ? "nav-badge danger" : "nav-badge";
        }
    });

    const totalEl = document.getElementById("statTotalTools");
    if (totalEl) totalEl.textContent = tools.length;

    const statRun = document.getElementById("statRunningTools");
    if (statRun) {
        statRun.textContent = runningCount;
        statRun.classList.toggle("is-active", runningCount > 0);
    }

    const schedEl = document.getElementById("statActiveSchedules");
    if (schedEl) schedEl.textContent = `${activeScheds} 启用`;

    const statAnom = document.getElementById("statAnomalies");
    if (statAnom) {
        statAnom.textContent = anomalyCount;
        statAnom.classList.toggle("is-danger", anomalyCount > 0);
    }

    const qState = appState.queue_state || {};
    const qRunning = Boolean(qState.running);
    const bqq = document.getElementById("btnQuickQueue");
    const bsq = document.getElementById("btnStopQueue");
    if (bqq) bqq.classList.toggle("u-hidden", qRunning);
    if (bsq) bsq.classList.toggle("u-hidden", !qRunning);

    const btnPipelineRun = document.getElementById("btnPipelineRun");
    const btnPipelineStop = document.getElementById("btnPipelineStop");
    if (btnPipelineRun) btnPipelineRun.classList.toggle("u-hidden", qRunning);
    if (btnPipelineStop) btnPipelineStop.classList.toggle("u-hidden", !qRunning);

    const anyRunning = runningCount > 0 || qRunning || schedRunningCount > 0;
    const btnStopMonitor = document.getElementById("btnStopMonitorTask");
    if (btnStopMonitor) {
        btnStopMonitor.classList.toggle("u-hidden", !anyRunning);
    }

    const qTag = document.getElementById("queueStateTag");
    if (qTag) {
        if (qRunning && Number(qState.wait_remaining_seconds || 0) > 0) {
            qTag.className = "tag tag-primary";
            qTag.textContent = `步间等待 (${qState.wait_remaining_seconds}s) → ${qState.next_tool_name || "下一步"}`;
        } else if (qRunning) {
            qTag.className = "tag tag-active";
            qTag.textContent = `执行中 (${(qState.current_step_index || 0) + 1}/${qState.total_steps || 1}): ${qState.current_tool_name || ""}`;
        } else {
            qTag.className = "tag";
            qTag.textContent = "空闲待命";
        }
    }

    const remoteDot = document.getElementById("remoteTopDot");
    if (remoteDot) {
        remoteDot.classList.toggle("u-hidden", !appState.config?.remote?.enabled);
    }
}

export async function stopCurrentActiveTask() {
    const qRunning = appState.queue_state && appState.queue_state.running;
    if (qRunning) {
        await stopActiveQueue();
        return;
    }

    const runningToolIds = Object.entries(appState.running_tools || {})
        .filter(([, info]) => info?.run_kind !== "service")
        .map(([id]) => id);
    const currentFilter = getGabSelectVal("terminalFilterSelect") || "all";
    if (currentFilter !== "all") {
        const matched = (appState.config.tools || []).find(t => t.name === currentFilter || t.id === currentFilter);
        if (matched && runningToolIds.includes(matched.id)) {
            await stopSingleTool(matched.id);
            return;
        }
    }

    if (runningToolIds.length > 0) {
        for (const tid of runningToolIds) {
            await stopSingleTool(tid);
        }
        return;
    }

    const activeSchedIds = Object.keys(appState.schedule_states || {});
    if (activeSchedIds.length > 0) {
        for (const sid of activeSchedIds) {
            await stopRunningSchedule(sid);
        }
        return;
    }

    showToast("当前没有正在运行的自动化任务", "#3b82f6");
}

export function renderHistoryTable() {
    const tbody = document.getElementById("historyTableBody");
    if (!tbody) return;
    const list = appState.history || [];
    const histTag = document.getElementById("historyCountTag");
    if (histTag) histTag.textContent = `${list.length} 条记录`;

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td class="u-pc-9fad94" colspan="7">暂无运行记录，可点击顶部【沙盒演练】或【一键启动日常序列】。</td></tr>`;
        return;
    }
    tbody.innerHTML = list.slice(0, 20).map(item => {
        let badge = `<span class="tag">${escapeHtml(item.status)}</span>`;
        if (item.status === "completed") badge = `<span class="tag tag-active">正常完成 (0)</span>`;
        else if (item.status === "running") badge = `<span class="tag tag-primary">运行中</span>`;
        else if (item.status === "stuck") badge = `<span class="tag tag-danger">卡死拦截</span>`;
        else if (item.status === "failed") badge = `<span class="tag tag-danger">异常 (${item.exit_code})</span>`;
        else if (item.status === "terminated") badge = `<span class="tag">手动终止</span>`;

        const runId = item.run_id || "";
        return `
        <tr>
            <td class="u-pc-dfdde1" onclick="viewHistoryLog('${runId}')" title="点击查看终端留档日志">
                <span class="u-pc-519908">${escapeHtml(item.tool_name)}</span>
            </td>
            <td>${escapeHtml(item.start_time)}</td>
            <td>${escapeHtml(item.end_time || "-")}</td>
            <td>${item.duration_seconds ? item.duration_seconds + "s" : "-"}</td>
            <td><code class="u-pc-1ca006" title="${escapeHtml(item.command_line)}">${escapeHtml(item.command_line)}</code></td>
            <td class="u-pointer" onclick="viewHistoryLog('${runId}')" title="点击查看日志">${badge}</td>
            <td>
                <div class="u-pc-b3e546">
                    <button class="btn btn-sm u-pc-d2016f" onclick="viewHistoryLog('${runId}')" title="查看本次运行的监控终端完整留档">
                        ${ICONS.fileText}
                        <span>查看日志</span>
                    </button>
                    <button class="btn-icon u-pc-83bfeb" onclick="openHistoryLogInEditor('${runId}')" title="使用系统记事本打开本地 .log 留档文件">
                        ${ICONS.externalLink}
                    </button>
                </div>
            </td>
        </tr>`;
    }).join("");
}

export async function viewHistoryLog(runId) {
    if (!runId) {
        showToast("未找到运行记录标识", "#ef4444");
        return;
    }
    uiState.currentViewingRunId = runId;
    uiState.currentViewingLogContent = "";

    openModal("historyLogModal");
    const titleEl = document.getElementById("histLogTitle");
    const badgeEl = document.getElementById("histLogStatusBadge");
    const metaFileEl = document.getElementById("histLogMetaFile");
    const metaDurEl = document.getElementById("histLogMetaDuration");
    const contentEl = document.getElementById("histLogContent");

    if (titleEl) titleEl.textContent = "正在读取留档日志...";
    if (badgeEl) {
        badgeEl.textContent = "读取中";
        badgeEl.className = "tag";
    }
    if (metaFileEl) metaFileEl.textContent = "日志文件: 加载中...";
    if (metaDurEl) metaDurEl.textContent = "运行状态: 读取中...";
    if (contentEl) contentEl.textContent = "正在从磁盘加载历史监控终端日志...\n";

    try {
        const res = await apiCall(`/api/history/${runId}/log`);
        const item = res || {};
        uiState.currentViewingLogContent = item.content || "";

        if (titleEl) titleEl.textContent = `[${item.tool_name || "任务"}] 终端留档日志`;
        if (badgeEl) {
            badgeEl.textContent = item.status === "completed" ? "正常完成" : (item.status === "failed" ? "异常退出" : (item.status === "stuck" ? "卡死拦截" : item.status));
            badgeEl.className = `tag ${item.status === "completed" ? "tag-active" : (item.status === "failed" || item.status === "stuck" ? "tag-danger" : "")}`;
        }
        if (metaFileEl) metaFileEl.textContent = `留档文件: ${item.log_path || "未生成"}`;
        if (metaDurEl) metaDurEl.textContent = `运行耗时: ${item.duration_seconds || 0}s | 启动时间: ${item.start_time || "-"}`;
        if (contentEl) {
            contentEl.textContent = item.content || "(留档日志为空)";
            contentEl.scrollTop = contentEl.scrollHeight;
        }
    } catch (e) {
        if (contentEl) contentEl.textContent = `加载日志失败: ${e.message}`;
        showToast("加载日志失败: " + e.message, "#ef4444");
    }
}

export async function openHistoryLogInEditor(runId) {
    const targetId = runId || uiState.currentViewingRunId;
    if (!targetId) return;
    try {
        const res = await apiCall(`/api/history/${targetId}/open-file`, "POST");
        showToast(res.message || "已在系统记事本中打开日志", "#10b981");
    } catch (e) {
        showToast("打开本地日志失败: " + e.message, "#ef4444");
    }
}

export function openCurrentHistoryLogInEditor() {
    return openHistoryLogInEditor(uiState.currentViewingRunId);
}

export function copyCurrentHistoryLog() {
    if (!uiState.currentViewingLogContent) {
        showToast("暂无可复制的日志内容", "#f59e0b");
        return;
    }
    navigator.clipboard.writeText(uiState.currentViewingLogContent).then(() => {
        showToast("已成功复制全部留档日志到剪贴板", "#10b981");
    }).catch(e => {
        showToast("复制失败: " + e.message, "#ef4444");
    });
}

