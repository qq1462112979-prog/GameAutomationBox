import { appState, uiState, collapseMemory, saveCollapseMemory, isCollapsed, toggleCollapsible, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, fmtSecClock, showToast, showConfirmDialog, openModal, closeModal, getToolAvatarHtml, getAdapterDisplayName, getAdapterSummary, resolveToolExecutionMode, getExecutionModeMeta, buildCliCacheKey } from "../core/utils.js";
import { mountGabSelect, getGabSelectVal, setGabSelectVal, renderGabSelectHtml } from "../ui/select.js";
import { renderGabTimePickerHtml } from "../ui/timepicker.js";
import { ICONS } from "../ui/icons.js";
import { renderToolsGrid, refreshProcessStatus, getCliInspectionFromStorage, renderCliOptionsForContainer, stopSingleTool } from "./tools.js";
import { focusRightSection, renderTerminalSelectors, renderTerminalLogs, renderAnomaliesOnly, clearTerminalLogs } from "./diagnostics.js";
import { renderSimpleWebuiView, stopToolWebServiceFromWebui } from "./webui.js";
import { renderGlobalSettingsForm } from "./settings_modals.js";

export function switchView(viewName) {
    document.querySelectorAll(".nav-item").forEach(el => {
        el.classList.toggle("active", el.getAttribute("data-view") === viewName);
    });
    document.querySelectorAll(".view-panel").forEach(el => {
        el.classList.toggle("active", el.id === `view-${viewName}`);
    });
    if (viewName === "settings") {
        refreshDisplayMetrics();
    }
    if (viewName === "webui") {
        renderSimpleWebuiView();
    }
}

export function renderAll() {
    renderHeaderAndBadges();
    renderLiveCockpit();
    renderPipeline();
    renderSchedules();
    renderHistoryTable();
    renderToolsGrid();
    renderSimpleWebuiView();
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

export function renderHeaderAndBadges() {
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

    document.getElementById("statTotalTools").textContent = tools.length;
    const statRun = document.getElementById("statRunningTools");
    statRun.textContent = runningCount;
    statRun.style.color = runningCount > 0 ? "var(--c-active)" : "var(--text-primary)";

    document.getElementById("statActiveSchedules").textContent = `${activeScheds} 启用`;
    const statAnom = document.getElementById("statAnomalies");
    statAnom.textContent = anomalyCount;
    statAnom.style.color = anomalyCount > 0 ? "var(--c-danger)" : "var(--text-primary)";

    const qState = appState.queue_state || {};
    const qRunning = Boolean(qState.running);
    const bqq = document.getElementById("btnQuickQueue");
    const bsq = document.getElementById("btnStopQueue");
    if (bqq) bqq.style.display = qRunning ? "none" : "inline-flex";
    if (bsq) bsq.style.display = qRunning ? "inline-flex" : "none";

    const btnPipelineRun = document.getElementById("btnPipelineRun");
    const btnPipelineStop = document.getElementById("btnPipelineStop");
    if (btnPipelineRun) btnPipelineRun.style.display = qRunning ? "none" : "inline-flex";
    if (btnPipelineStop) btnPipelineStop.style.display = qRunning ? "inline-flex" : "none";

    const anyRunning = runningCount > 0 || qRunning || schedRunningCount > 0;
    const btnStopMonitor = document.getElementById("btnStopMonitorTask");
    if (btnStopMonitor) {
        btnStopMonitor.style.display = anyRunning ? "inline-flex" : "none";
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
        remoteDot.style.display = appState.config?.remote?.enabled ? "inline-block" : "none";
    }
}

// -------------------------------------------------------------------------
// 模块 1：集中执行序列 (支持单步高级参数抽屉折叠) + 定时规则 + 历史表 (默认收起)
// -------------------------------------------------------------------------
export function getMainQueue() {
    if (!appState.config.queues || appState.config.queues.length === 0) {
        appState.config.queues = [{
            id: "queue_daily_main",
            name: "日常集中执行序列 (Pipeline)",
            steps: [],
            post_action: "none"
        }];
    }
    const q = appState.config.queues[0];
    if (q && !q.name) {
        q.name = "日常集中执行序列 (Pipeline)";
    }
    return q;
}

export const POST_ACTION_OPTIONS = [
    { value: "none", label: "无动作 (保持运行)" },
    { value: "close_games", label: "关全部游戏与模拟器" },
    { value: "close_gab_window", label: "关闭 GAB 窗口" },
    { value: "exit_gab", label: "退出 GAB 服务" },
    { value: "system_sleep", label: "电脑休眠" },
    { value: "system_shutdown", label: "电脑关机 (60s)" }
];

export const ACTION_CONDITION_OPTIONS = [
    { value: "always", label: "无论成败" },
    { value: "on_success", label: "仅全部成功" },
    { value: "on_failure", label: "仅异常失败" }
];

export function renderPipeline() {
    if (stepDragState && stepDragState.active) {
        pendingPipelineRender = true;
        return;
    }
    const container = document.getElementById("pipelineContainer");
    const footerEl = document.getElementById("queueFooterControls");
    if (!container) return;
    const queue = getMainQueue();
    const tools = appState.config.tools || [];
    const toolsMap = {};
    tools.forEach(t => toolsMap[t.id] = t);

    const stepResults = (appState.queue_state && appState.queue_state.step_results) || [];
    const resultsByStepId = {};
    stepResults.forEach(r => resultsByStepId[r.step_id] = r.status);

    const addStepFooterHtml = `
    <div class="step-add-footer">
        <button class="btn btn-block step-add-btn" onclick="openAddStepModal()" title="添加步骤">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            <span>添加步骤</span>
        </button>
    </div>`;

    if (!queue.steps || queue.steps.length === 0) {
        container.innerHTML = `
        <div class="step-empty-box">
            序列为空，请添加步骤。
        </div>` + addStepFooterHtml;
    } else {
        const toolOpts = tools.map(t => ({ value: t.id, label: t.name }));
        const stepsHtml = queue.steps.map((step, idx) => {
            const tool = toolsMap[step.tool_id] || { name: `未知工具(${step.tool_id})`, game_name: "", adapter_id: "generic" };
            const st = resultsByStepId[step.step_id] || "pending";
            let statusBadge = `<span class="tag">待执行</span>`;
            if (st === "running") statusBadge = `<span class="tag tag-primary"><span class="live-dot-pulse"></span>运行中</span>`;
            else if (st === "completed") statusBadge = `<span class="tag tag-active">已完成</span>`;
            else if (st === "stuck" || st === "failed") statusBadge = `<span class="tag tag-danger">异常</span>`;
            else if (st === "terminated") statusBadge = `<span class="tag tag-warn">已中止</span>`;

            const drawerKey = `step_drawer_${step.step_id || idx}`;
            const drawerCollapsed = isCollapsed(drawerKey, false);
            const stepParamMode = step.param_mode || "preset";
            const isPreset = (stepParamMode === "preset");
            const execMode = resolveToolExecutionMode(tool);
            const execModeMeta = getExecutionModeMeta(execMode);
            const adSummary = getAdapterSummary(tool.adapter_id || "generic");
            const hasTaskOverride = Boolean(step.config_override_enabled && Array.isArray(step.task_overrides) && step.task_overrides.length > 0);
            const overrideOnCount = hasTaskOverride ? step.task_overrides.filter(t => t && t.enabled).length : 0;
            const hasCardTaskPreset = Boolean(tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
            const cardPresetOnCount = hasCardTaskPreset ? tool.task_overrides.filter(t => t && t.enabled).length : 0;
            const liveToolArgs = ((step.use_gui_mode || execMode === "gui_observe") ? (tool.gui_args || tool.cli_args) : tool.cli_args) || "";

            const stepSelectHtml = renderGabSelectHtml(
                `step_tool_sel_${idx}`,
                toolOpts.length ? toolOpts : [{ value: step.tool_id, label: tool.name }],
                step.tool_id,
                (val) => changeStepTool(idx, val),
                "min-width:170px; max-width:260px;",
                "compact"
            );

            return `
            <div class="pipeline-step-box ${st}"
                 id="step_box_${idx}"
                 onclick="onCardDrawerClick(event, '${drawerKey}')"
                 onpointerdown="onStepPointerDown(event, ${idx})"
                 ondragstart="return false;">
                <div class="pipeline-step">
                    <div class="step-row-left">
                        <span class="step-drag-handle" title="拖拽排序">${ICONS.drag}</span>
                        <span class="step-index">${idx + 1}</span>
                        ${getToolAvatarHtml(tool)}
                        <div class="step-row-info">
                            <div class="step-select-row">${stepSelectHtml}</div>
                            <div class="step-meta-row">
                                ${escapeHtml(tool.game_name || "未指定")} · <span class="step-mode-label ${isPreset ? 'is-preset' : 'is-custom'}">${isPreset ? '预设参数' : '自定义参数'}</span>${hasTaskOverride ? ` · <span class="step-seq-override-tag">步骤序列覆写 ${overrideOnCount}/${step.task_overrides.length}</span>` : (hasCardTaskPreset ? ` · <span class="step-seq-preset-tag">跟随卡片预设 ${cardPresetOnCount}/${tool.task_overrides.length}</span>` : "")} · 间隔 ${step.wait_after_seconds || 0}s
                            </div>
                        </div>
                    </div>
                    <div class="step-row-actions">
                        ${statusBadge}
                        <button class="btn-icon danger" onclick="removeStep(${idx})" title="移除">${ICONS.trash}</button>
                        <input type="checkbox" class="gab-switch" ${step.enabled ? "checked" : ""} onchange="toggleStepEnabled(${idx}, this.checked)" title="启用/跳过">
                    </div>
                </div>
                <div id="${drawerKey}" class="pipeline-step-drawer step-drawer-body" style="display:${drawerCollapsed ? 'none' : 'flex'};" onclick="event.stopPropagation();">
                    <label class="step-drawer-check" onclick="event.stopPropagation();" title="开启后启用右侧的覆盖参数，不开启则使用脚本预设的参数">
                        <input type="checkbox" class="gab-switch" ${!isPreset ? "checked" : ""} onclick="event.stopPropagation();" onchange="setStepParamMode(${idx}, this.checked ? 'custom' : 'preset')">
                        <span class="step-drawer-check-txt ${!isPreset ? 'is-custom' : ''}">覆盖参数</span>
                    </label>
                    <div class="step-args-wrap">
                        ${isPreset ? `
                            <span class="step-field-label">生效参数:</span>
                            <input class="input font-mono step-args-input is-preset" readonly value="${escapeHtml(liveToolArgs || execModeMeta.emptyArgsLabel)}" title="当前动态跟随脚本库配置。若在脚本库修改启动参数，任务序列将实时生效">
                            <span class="tag step-preset-badge">跟随库中设置</span>
                        ` : `
                            <span class="step-field-label">自定义参数:</span>
                            <input id="step_custom_args_${idx}" class="input font-mono step-args-input" value="${escapeHtml(step.override_args || "")}" onchange="updateStepField(${idx}, 'override_args', this.value)" placeholder="输入自定义命令行参数，如 -o -c">
                            <button type="button" class="btn btn-sm step-copy-btn" title="将当前脚本库设置的参数复制到此输入框" onclick="fillStepWithToolArgs(${idx})">复制库参数</button>
                        `}
                    </div>
                    <div class="step-wait-wrap">
                        <span class="step-field-label">步间等待(秒):</span>
                        <input type="number" class="input input-sm input-w-xs" value="${step.wait_after_seconds}" onchange="updateStepField(${idx}, 'wait_after_seconds', parseInt(this.value||0))">
                    </div>
                    ${(adSummary?.has_task_sequence || adSummary?.supports_schema_edit) ? `
                    <div class="step-seq-override-wrap">
                        <button type="button" class="btn btn-sm ${hasTaskOverride ? 'btn-primary' : ''}" onclick="openStepTaskOverrideModal(${idx}, getMainQueue)" title="配置本步骤运行前的临时任务序列覆写（运行前快照备份，结束后自动还原）">
                            ${ICONS.listChecks}
                            <span>${hasTaskOverride ? `序列覆写 (${overrideOnCount}/${step.task_overrides.length})` : (hasCardTaskPreset ? `临时覆写 (当前跟随卡片 ${cardPresetOnCount}/${tool.task_overrides.length})` : "临时覆写序列")}</span>
                        </button>
                        ${hasTaskOverride ? `<button type="button" class="btn btn-sm" onclick="clearStepTaskOverrideDirect(${idx})" title="清除步骤覆写，恢复跟随卡片预设或工具配置">还原</button>` : ""}
                    </div>` : ""}
                </div>
            </div>`;
        }).join("");

        container.innerHTML = stepsHtml + addStepFooterHtml;
    }

    if (footerEl) {
        const legacyMap = { close_tools: "close_games", sleep_pc: "system_sleep" };
        const qPost = legacyMap[queue.post_action] || queue.post_action || "none";
        const qCond = queue.action_condition || "on_success";
        const postSelHtml = renderGabSelectHtml(
            "queuePostActionSelect",
            POST_ACTION_OPTIONS,
            qPost,
            (val) => { queue.post_action = val; saveQueueChanges(true); },
            "width:175px;",
            "compact"
        );
        const condSelHtml = renderGabSelectHtml(
            "queueActionCondSelect",
            ACTION_CONDITION_OPTIONS,
            qCond,
            (val) => { queue.action_condition = val; saveQueueChanges(true); },
            "width:115px;",
            "compact"
        );
        footerEl.innerHTML = `
        <div class="queue-footer-bar">
            <span class="u-pc-fb85f9">序列结束后动作</span>
            <div class="u-pc-8b3546">
                ${postSelHtml}
                ${condSelHtml}
            </div>
        </div>`;
    }
}

// -------------------------------------------------------------------------
// 序列步骤拖拽排序 (Pointer Events，兼容 Tauri WebView2 与所有桌面浏览器)
// -------------------------------------------------------------------------
export let stepDragState = null;
export let pendingPipelineRender = false;
export let suppressStepCardClick = false;

export function onStepPointerDown(e, idx) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .pipeline-step-drawer")) {
        return;
    }

    const steps = getMainQueue().steps || [];
    if (steps.length < 2) return;

    const box = document.getElementById(`step_box_${idx}`);
    if (!box) return;

    const fromHandle = Boolean(e.target.closest(".step-drag-handle"));
    if (fromHandle) {
        e.preventDefault();
    }

    cleanupStepDrag(false);
    const rect = box.getBoundingClientRect();
    stepDragState = {
        sourceIdx: idx,
        targetIdx: idx,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        threshold: fromHandle ? 3 : 5,
        active: false,
        sourceBox: box,
        ghostEl: null
    };

    window.addEventListener("pointermove", onStepPointerMove);
    window.addEventListener("pointerup", onStepPointerUp);
    window.addEventListener("pointercancel", onStepPointerCancel);
    window.addEventListener("keydown", onStepDragKeyDown);
}

export function onStepPointerMove(e) {
    if (!stepDragState) return;

    if (!stepDragState.active) {
        const dist = Math.hypot(e.clientX - stepDragState.startX, e.clientY - stepDragState.startY);
        if (dist < stepDragState.threshold) return;

        stepDragState.active = true;
        window.getSelection()?.removeAllRanges();
        closeAllGabSelects();
        document.body.classList.add("is-step-dragging");
        stepDragState.sourceBox.classList.add("is-dragging");

        const ghost = stepDragState.sourceBox.cloneNode(true);
        ghost.removeAttribute("id");
        ghost.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
        ghost.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
        ghost.classList.add("pipeline-step-ghost");
        ghost.style.width = `${stepDragState.width}px`;
        ghost.style.left = `${e.clientX - stepDragState.offsetX}px`;
        ghost.style.top = `${e.clientY - stepDragState.offsetY}px`;
        document.body.appendChild(ghost);
        stepDragState.ghostEl = ghost;
    }

    if (stepDragState.ghostEl) {
        stepDragState.ghostEl.style.left = `${e.clientX - stepDragState.offsetX}px`;
        stepDragState.ghostEl.style.top = `${e.clientY - stepDragState.offsetY}px`;
    }

    const boxes = Array.from(document.querySelectorAll("#pipelineContainer .pipeline-step-box"));
    let hoverIdx = stepDragState.sourceIdx;

    if (boxes.length > 0) {
        const firstRect = boxes[0].getBoundingClientRect();
        const lastRect = boxes[boxes.length - 1].getBoundingClientRect();
        if (e.clientY < firstRect.top) {
            hoverIdx = 0;
        } else if (e.clientY > lastRect.bottom) {
            hoverIdx = boxes.length - 1;
        } else {
            for (let i = 0; i < boxes.length; i++) {
                const r = boxes[i].getBoundingClientRect();
                if (e.clientY >= r.top && e.clientY <= r.bottom) {
                    hoverIdx = i;
                    break;
                }
                if (i > 0) {
                    const prevR = boxes[i - 1].getBoundingClientRect();
                    if (e.clientY > prevR.bottom && e.clientY < r.top) {
                        hoverIdx = (e.clientY - prevR.bottom) < (r.top - e.clientY) ? i - 1 : i;
                        break;
                    }
                }
            }
        }
    }

    stepDragState.targetIdx = hoverIdx;
    boxes.forEach((b, i) => {
        b.classList.remove("drag-over", "drag-over-top", "drag-over-bottom");
        if (i === hoverIdx && hoverIdx !== stepDragState.sourceIdx) {
            b.classList.add("drag-over");
            b.classList.add(hoverIdx < stepDragState.sourceIdx ? "drag-over-top" : "drag-over-bottom");
        }
    });
}

export async function onStepPointerUp() {
    if (!stepDragState) return;
    const { active, sourceIdx, targetIdx } = stepDragState;
    cleanupStepDrag(false);

    if (active) {
        suppressStepCardClick = true;
        setTimeout(() => { suppressStepCardClick = false; }, 120);
    }

    if (active && targetIdx !== null && targetIdx !== sourceIdx) {
        const steps = getMainQueue().steps;
        if (steps && sourceIdx >= 0 && sourceIdx < steps.length && targetIdx >= 0 && targetIdx < steps.length) {
            const [movedStep] = steps.splice(sourceIdx, 1);
            steps.splice(targetIdx, 0, movedStep);
            pendingPipelineRender = false;
            renderPipeline();
            await saveQueueChanges();
            showToast("已更新步骤顺序", "#10b981");
            return;
        }
    }

    if (pendingPipelineRender) {
        pendingPipelineRender = false;
        renderPipeline();
    }
}

export function onStepPointerCancel() {
    cleanupStepDrag(true);
}

export function onStepDragKeyDown(e) {
    if (e.key === "Escape") {
        cleanupStepDrag(true);
    }
}

export function cleanupStepDrag(flushPending = true) {
    window.removeEventListener("pointermove", onStepPointerMove);
    window.removeEventListener("pointerup", onStepPointerUp);
    window.removeEventListener("pointercancel", onStepPointerCancel);
    window.removeEventListener("keydown", onStepDragKeyDown);

    if (stepDragState?.ghostEl) {
        stepDragState.ghostEl.remove();
    }
    stepDragState = null;

    document.body.classList.remove("is-step-dragging");
    document.querySelectorAll("#pipelineContainer .pipeline-step-box").forEach(el => {
        el.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
    });

    if (flushPending && pendingPipelineRender) {
        pendingPipelineRender = false;
        renderPipeline();
    }
}

export async function changeStepTool(idx, newToolId) {
    const queue = getMainQueue();
    if (!queue || !queue.steps) return;
    const step = queue.steps[idx];
    if (!step) return;
    step.tool_id = newToolId;

    const tools = appState.config.tools || [];
    const newTool = tools.find(t => t.id === newToolId);
    
    // 仅在自定义模式且参数为空时预填，预设模式下保持动态跟随
    if (step.param_mode === "custom" && !step.override_args && newTool) {
        step.override_args = newTool.cli_args || "";
    }

    await saveQueueChanges();
    renderPipeline();
    showToast(`步骤 ${idx + 1} 已切换为: ${newTool ? newTool.name : newToolId}`, "#10b981");
}

export async function setStepParamMode(idx, mode) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const step = queue.steps[idx];
    step.param_mode = mode;
    // 若切换到 custom 且当前无自定义参数，自动预填库中参数方便微调
    if (mode === "custom" && !step.override_args) {
        const tools = appState.config.tools || [];
        const tool = tools.find(t => t.id === step.tool_id);
        if (tool) {
            step.override_args = tool.cli_args || tool.gui_args || "";
        }
    }
    const drawerKey = `step_drawer_${step.step_id || idx}`;
    collapseMemory[drawerKey] = false;
    saveCollapseMemory();
    await saveQueueChanges(true);
    renderPipeline();
    showToast(mode === "preset" ? "步骤已设为跟随脚本库预设参数" : "步骤已设为自定义覆盖参数", "#10b981");
}

export function fillStepWithToolArgs(idx) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === queue.steps[idx].tool_id);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    queue.steps[idx].override_args = args;
    const el = document.getElementById(`step_custom_args_${idx}`);
    if (el) el.value = args;
    saveQueueChanges(true);
    showToast("已填入当前脚本库参数", "#10b981");
}

export function copyToolArgsToAddStepInput() {
    const toolId = getGabSelectVal("addStepToolSelect");
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    const input = document.getElementById("addStepOverrideArgs");
    if (input) input.value = args;
    showToast("已复制当前脚本库参数", "#10b981");
}

export function onAddStepParamModeChange(val) {
    const isPreset = (val === "preset");
    const presetNotice = document.getElementById("addStepPresetNotice");
    const customContainer = document.getElementById("addStepCustomContainer");
    if (presetNotice) presetNotice.style.display = isPreset ? "flex" : "none";
    if (customContainer) customContainer.style.display = isPreset ? "none" : "block";

    if (!isPreset) {
        const toolId = getGabSelectVal("addStepToolSelect");
        const tools = appState.config.tools || [];
        const tool = tools.find(t => t.id === toolId);
        const argsInput = document.getElementById("addStepOverrideArgs");
        if (argsInput && !argsInput.value && tool) {
            argsInput.value = tool.cli_args || tool.gui_args || "";
        }
    }
}

export function onCardDrawerClick(e, drawerKey) {
    if (suppressStepCardClick) {
        suppressStepCardClick = false;
        return;
    }
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .step-drag-handle, .pipeline-step-drawer")) {
        return;
    }
    toggleStepDrawer(drawerKey);
}

export function toggleStepDrawer(drawerKey) {
    const el = document.getElementById(drawerKey);
    if (!el) return;
    const isHidden = el.classList.contains("u-hidden") || el.style.display === "none";
    const openDisplay = el.dataset.display || "flex";
    el.classList.remove("u-hidden");
    el.style.display = isHidden ? openDisplay : "none";
    collapseMemory[drawerKey] = !isHidden;
    saveCollapseMemory();
}

export async function toggleStepEnabled(idx, val) {
    const step = getMainQueue().steps[idx];
    if (!step) return;
    step.enabled = val;
    await saveQueueChanges(true);
}

export function updateStepField(idx, field, val) {
    getMainQueue().steps[idx][field] = val;
    if (field === "wait_after_seconds" || field === "tool_id") renderPipeline();
}

export function moveStep(idx, dir) {
    const steps = getMainQueue().steps;
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    const tmp = steps[idx];
    steps[idx] = steps[target];
    steps[target] = tmp;
    renderPipeline();
}

export async function removeStep(idx) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "移除步骤",
            message: "确定要从任务序列中移除该步骤吗？",
            confirmText: "移除步骤",
            isDanger: true
        });
        if (!ok) return;
    }
    getMainQueue().steps.splice(idx, 1);
    await saveQueueChanges();
    renderPipeline();
}

export function openAddStepModal() {
    const tools = appState.config.tools || [];
    if (tools.length === 0) {
        showToast("请先在脚本库中添加脚本", "#ef4444");
        return;
    }

    const opts = tools.map(t => ({
        value: t.id,
        label: `${t.name} · ${t.game_name || getAdapterDisplayName(t.adapter_id)}`
    }));
    mountGabSelect("addStepToolSelect", opts, tools[0].id, () => onAddStepToolChange());

    // 默认模式：脚本库预设参数
    mountGabSelect(
        "addStepParamModeSelect",
        [
            { value: "preset", label: "脚本库预设参数 (跟随库中配置动态生效)" },
            { value: "custom", label: "自定义覆盖参数 (为该步骤单独指定参数)" }
        ],
        "preset",
        (val) => onAddStepParamModeChange(val)
    );

    const waitInput = document.getElementById("addStepWaitSeconds");
    if (waitInput) waitInput.value = 10;
    const enabledInput = document.getElementById("addStepEnabled");
    if (enabledInput) enabledInput.checked = true;

    onAddStepToolChange();
    onAddStepParamModeChange("preset");

    openModal("addStepModal");
}

export async function onAddStepToolChange() {
    const toolId = getGabSelectVal("addStepToolSelect");
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    if (!tool) return;

    const execMode = resolveToolExecutionMode(tool);
    const execModeMeta = getExecutionModeMeta(execMode);

    // 实时更新预设参数显示值
    const liveArgs = (execMode === "gui_observe" ? (tool.gui_args || tool.cli_args) : (tool.cli_args || tool.gui_args) || "").trim();
    const presetValEl = document.getElementById("addStepPresetVal");
    if (presetValEl) {
        presetValEl.textContent = liveArgs || execModeMeta.emptyArgsLabel;
    }

    const argsInput = document.getElementById("addStepOverrideArgs");
    if (argsInput && !argsInput.value) {
        argsInput.value = liveArgs;
    }

    // 预览选中的第三方工具
    const preview = document.getElementById("addStepToolPreview");
    if (preview) {
        const hasExecPath = Boolean((tool.cli_exec_path || tool.gui_exec_path || "").trim());
        preview.innerHTML = `
            ${getToolAvatarHtml(tool)}
            <div class="u-pc-e2cc31">
                <div class="u-pc-f670d9">${escapeHtml(tool.name)} <span class="tag ${execModeMeta.tagClass}">${escapeHtml(execModeMeta.shortLabel)}</span></div>
                <div class="u-pc-6df1d6">
                    游戏：${escapeHtml(tool.game_name || "未指定")} · 适配器：${escapeHtml(getAdapterDisplayName(tool.adapter_id))} · 路径：${hasExecPath ? '已配置' : '未配置'}
                </div>
            </div>
        `;
    }

    // 渲染该工具的启动参数对照表与快捷预设
    try {
        const cacheKey = buildCliCacheKey(tool);
        let res = getCliInspectionFromStorage(cacheKey);
        if (!res) {
            if (execMode === "gui_observe") {
                res = { execution_mode: "gui_observe", presets: [], options: [] };
            } else {
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: false,
                    execution_mode_override: tool.execution_mode_override || ""
                });
            }
        }
        if (res && !res.execution_mode) {
            res = { ...res, execution_mode: execMode };
        }
        renderCliOptionsForContainer("addStepPresetsBox", "addStepOptionsBox", "addStepOverrideArgs", res);
    } catch (e) {
        // 静默
    }
}

export async function confirmAddStep() {
    const toolId = getGabSelectVal("addStepToolSelect");
    if (!toolId) {
        showToast("请选择脚本", "#ef4444");
        return;
    }

    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    const toolName = tool ? tool.name : toolId;

    const paramMode = getGabSelectVal("addStepParamModeSelect") || "preset";
    const overrideArgs = (paramMode === "custom") ? (document.getElementById("addStepOverrideArgs")?.value || "") : "";
    const waitSeconds = parseInt(document.getElementById("addStepWaitSeconds")?.value || "10", 10);
    const enabled = document.getElementById("addStepEnabled") ? document.getElementById("addStepEnabled").checked : true;

    const newStep = {
        step_id: "step_" + Math.random().toString(36).substring(2, 8),
        tool_id: toolId,
        enabled: enabled,
        param_mode: paramMode,
        override_args: overrideArgs,
        use_gui_mode: false,
        wait_after_seconds: isNaN(waitSeconds) ? 10 : waitSeconds
    };

    getMainQueue().steps.push(newStep);
    await saveQueueChanges();
    renderPipeline();
    closeModal("addStepModal");
    showToast(`已添加步骤: ${toolName}`, "#10b981");
}

export async function saveQueueChanges(silent = false) {
    try {
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        if (!silent) showToast("已保存任务序列", "#10b981");
    } catch (e) {
        showToast("保存序列失败: " + e.message, "#ef4444");
    }
}

export async function startMainQueue(dryRun = false) {
    try {
        if (appState.config.settings?.auto_clear_logs_on_run) {
            await clearTerminalLogs();
        }
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        const res = await apiCall(`/api/queues/${q.id}/start?dry_run=${dryRun}`, "POST");
        if (res.success) {
            showToast(dryRun ? "已启动沙盒演练序列" : res.message, "#10b981");
            focusRightSection("terminal");
        } else {
            showToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动序列失败: " + e.message, "#ef4444");
    }
}

export async function stopActiveQueue() {
    try {
        showToast("正在强制中止任务序列并清理进程...", "#f59e0b");
        const res = await apiCall("/api/queues/stop", "POST");
        showToast(res.message || "已成功中止队列并清理关联进程", "#ef4444");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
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

export function setDashboardGridMode(mode) {
    const grid = document.getElementById("pipelineScheduleGrid");
    const btnCols = document.getElementById("btnDashLayoutCols");
    const btnStack = document.getElementById("btnDashLayoutStack");
    if (!grid) return;
    const isStack = mode === "stack";
    grid.classList.toggle("stacked-mode", isStack);
    if (btnCols && btnStack) {
        btnCols.className = !isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
        btnCols.style.background = !isStack ? "" : "transparent";
        btnStack.className = isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
        btnStack.style.background = isStack ? "" : "transparent";
    }
}

export function buildScheduleStatusTagsHtml(s, runState) {
    const winSyncTag = s.sync_to_windows
        ? `<span class="tag sched-win-tag" title="已托管至 Windows 任务计划">Win 托管</span>`
        : "";
    const statusTag = s.enabled
        ? `<span class="tag tag-active">已启用</span>`
        : `<span class="tag">已停用</span>`;
    const runningTag = runState
        ? `<span class="tag tag-primary"><span class="live-dot-pulse"></span>${escapeHtml(runState.phase_label || "运行中")}</span>`
        : "";
    return `${winSyncTag}${runningTag}${statusTag}`;
}

export function buildScheduleLiveMetaHtml(runState) {
    if (!runState) return "";
    const detail = runState.current_tool_name
        ? `当前执行: ${runState.current_tool_name}`
        : (runState.phase_label || "正在执行中");
    return `<div class="sched-live-sub">● ${escapeHtml(detail)} (始于 ${escapeHtml(runState.started_at || "-")})</div>`;
}

export function buildScheduleRunActionHtml(schedId, runState) {
    const safeId = escapeHtml(schedId);
    if (runState) {
        return `<button class="btn-icon danger-active" onclick="stopRunningSchedule('${safeId}')" title="中止当前计划">${ICONS.stop}</button>`;
    }
    return `<button class="btn-icon" onclick="manuallyTriggerSchedule('${safeId}')" title="立即执行">${ICONS.play}</button>`;
}

export function syncScheduleRunningStates() {
    const schedules = appState.config.schedules || [];
    const schedStates = appState.schedule_states || {};
    schedules.forEach(s => {
        const boxEl = document.getElementById(`sched_box_${s.id}`);
        if (!boxEl) return;
        const runState = schedStates[s.id] || null;
        boxEl.classList.toggle("running", Boolean(runState));

        const badgeSlot = document.getElementById(`sched_run_badge_${s.id}`);
        if (badgeSlot) {
            badgeSlot.innerHTML = buildScheduleStatusTagsHtml(s, runState);
        }

        const metaSlot = document.getElementById(`sched_run_meta_${s.id}`);
        if (metaSlot) {
            metaSlot.innerHTML = buildScheduleLiveMetaHtml(runState);
        }

        const actionSlot = document.getElementById(`sched_run_action_${s.id}`);
        if (actionSlot) {
            actionSlot.innerHTML = buildScheduleRunActionHtml(s.id, runState);
        }
    });
}

// 定时与周期规则 (与左列任务序列保持一致的紧凑主行 + 可折叠参数抽屉结构)
export function renderSchedules() {
    const schedContainer = document.getElementById("schedulesContainer");
    if (!schedContainer) return;
    const schedules = appState.config.schedules || [];
    const queues = appState.config.queues || [];
    const tools = appState.config.tools || [];
    const schedStates = appState.schedule_states || {};

    const countTag = document.getElementById("scheduleCountTag");
    if (countTag) countTag.textContent = `${schedules.length} 项`;

    if (schedules.length === 0) {
        schedContainer.innerHTML = `<div class="sched-empty-box">暂无计划。</div>`;
        return;
    }

    const actionLabels = {
        none: "无动作",
        close_games: "关游戏与模拟器",
        close_gab_window: "关 GAB 窗口",
        exit_gab: "退出 GAB 服务",
        system_sleep: "电脑休眠",
        system_shutdown: "电脑关机"
    };
    const condLabels = {
        always: "无论成败",
        on_success: "仅成功",
        on_failure: "仅异常"
    };

    const targetOptions = [
        ...queues.map(q => ({
            value: `queue:${q.id}`,
            label: `[序列] ${q.name || "日常任务序列"}`
        })),
        ...tools.map(t => ({
            value: `tool:${t.id}`,
            label: `[脚本] ${t.name}`
        }))
    ];

    const modeOptions = [
        { value: "daily", label: "每日定时" },
        { value: "interval", label: "周期循环 (分)" }
    ];

    schedContainer.innerHTML = schedules.map((s, idx) => {
        const sDrawerKey = `sched_drawer_${s.id || idx}`;
        const sDrawerCollapsed = isCollapsed(sDrawerKey, false);
        const runState = schedStates[s.id] || null;
        const modeSummary = s.schedule_mode === "daily" ? `每日 ${escapeHtml(s.daily_time)}` : `每 ${s.interval_minutes} 分`;

        const actVal = s.post_action || "none";
        const condVal = s.action_condition || "always";
        const actionText = actionLabels[actVal] || "无动作";
        const condText = condLabels[condVal] || "无论成败";
        const isDangerous = actVal === "system_shutdown" || actVal === "exit_gab";
        const actionPill = (actVal && actVal !== "none")
            ? ` · 结束后：<b class="sched-action-accent ${isDangerous ? 'is-danger' : ''}">${actionText} [${condText}]</b>`
            : "";

        const currentTargetKey = `${s.target_type || "queue"}:${s.target_id || "queue_daily_main"}`;
        let targetDisplayName = "日常任务序列";
        if (s.target_type === "tool") {
            const matchedTool = tools.find(t => t.id === s.target_id);
            targetDisplayName = matchedTool ? matchedTool.name : "单个脚本";
        } else {
            const matchedQueue = queues.find(q => q.id === s.target_id);
            if (matchedQueue) {
                targetDisplayName = matchedQueue.name || "日常任务序列";
            }
        }

        const targetSelHtml = renderGabSelectHtml(`sched_target_${idx}`, targetOptions, currentTargetKey, (val) => {
            updateScheduleTarget(idx, val);
            renderSchedules();
        }, "width:100%;", "compact");

        const modeSelHtml = renderGabSelectHtml(`sched_mode_${idx}`, modeOptions, s.schedule_mode || "daily", (val) => {
            updateScheduleField(idx, "schedule_mode", val);
        }, "width:100%;", "compact");

        const postSelHtml = renderGabSelectHtml(`sched_post_${idx}`, POST_ACTION_OPTIONS, actVal, (val) => {
            updateScheduleField(idx, "post_action", val);
            renderSchedules();
        }, "width:100%;", "compact");

        const condSelHtml = renderGabSelectHtml(`sched_cond_${idx}`, ACTION_CONDITION_OPTIONS, condVal, (val) => {
            updateScheduleField(idx, "action_condition", val);
            renderSchedules();
        }, "width:100%;", "compact");

        return `
        <div id="sched_box_${escapeHtml(s.id)}" class="pipeline-step-box ${runState ? 'running' : ''}" onclick="onCardDrawerClick(event, '${sDrawerKey}')">
            <div class="pipeline-step">
                <div class="sched-main-left">
                    <input type="checkbox" class="gab-switch" ${s.enabled ? "checked" : ""} onchange="updateScheduleField(${idx}, 'enabled', this.checked); saveScheduleIdx(${idx});" title="启用/停用">
                    <div class="sched-main-text">
                        <div class="sched-title">${escapeHtml(s.name)}</div>
                        <div class="sched-sub">${modeSummary} · ${escapeHtml(targetDisplayName)}${actionPill}</div>
                        <div id="sched_run_meta_${escapeHtml(s.id)}">${buildScheduleLiveMetaHtml(runState)}</div>
                    </div>
                </div>
                <div class="sched-actions">
                    <span id="sched_run_badge_${escapeHtml(s.id)}" class="sched-actions">${buildScheduleStatusTagsHtml(s, runState)}</span>
                    <span id="sched_run_action_${escapeHtml(s.id)}">${buildScheduleRunActionHtml(s.id, runState)}</span>
                    <button class="btn-icon primary" onclick="saveScheduleIdx(${idx})" title="保存">${ICONS.save}</button>
                    <button class="btn-icon danger" onclick="deleteSchedule('${escapeHtml(s.id)}')" title="删除">${ICONS.trash}</button>
                </div>
            </div>
            <div id="${sDrawerKey}" data-display="grid" class="pipeline-step-drawer sched-drawer-grid" style="display:${sDrawerCollapsed ? 'none' : 'grid'};">
                <div>
                    <div class="sched-field-label">计划名称</div>
                    <input class="input sched-field-input" value="${escapeHtml(s.name)}" onchange="updateScheduleField(${idx}, 'name', this.value)">
                </div>
                <div>
                    <div class="sched-field-label">执行目标</div>
                    ${targetSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">触发方式</div>
                    ${modeSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">${s.schedule_mode === "daily" ? "触发时间" : "间隔(分钟)"}</div>
                    ${s.schedule_mode === "daily" ? renderGabTimePickerHtml(
                        `sched_time_${s.id || idx}`,
                        s.daily_time,
                        (val) => updateScheduleField(idx, "daily_time", val)
                    ) : `
                        <input type="number" class="input input-sm" value="${s.interval_minutes}" onchange="updateScheduleField(${idx}, 'interval_minutes', parseInt(this.value||60))">
                    `}
                </div>
                <div>
                    <div class="sched-field-label">结束后动作</div>
                    ${postSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">触发条件</div>
                    ${condSelHtml}
                </div>
                <div class="sched-win-box">
                    <div class="sched-win-top">
                        <label class="sched-win-check">
                            <input type="checkbox" ${s.sync_to_windows ? "checked" : ""} onchange="updateScheduleField(${idx}, 'sync_to_windows', this.checked); saveScheduleIdx(${idx});">
                            <span class="sched-win-label">同步 Windows 任务计划</span>
                        </label>
                        <span class="sched-win-status ${s.sync_to_windows ? 'is-synced' : ''}">
                            ${s.sync_to_windows ? '● 系统底层已托管' : '○ 仅应用内定时'}
                        </span>
                    </div>
                    ${s.sync_to_windows ? `
                        <label class="sched-wake-check">
                            <input type="checkbox" ${s.wake_to_run !== false ? "checked" : ""} onchange="updateScheduleField(${idx}, 'wake_to_run', this.checked); saveScheduleIdx(${idx});">
                            <span>睡眠/待机时唤醒电脑 (WakeToRun)</span>
                        </label>
                    ` : ''}
                </div>
            </div>
        </div>`;
    }).join("");
}

export function updateScheduleField(idx, field, val) {
    appState.config.schedules[idx][field] = val;
    if (field === "schedule_mode") renderSchedules();
}

export function updateScheduleTarget(idx, combined) {
    const [ttype, tid] = combined.split(":");
    appState.config.schedules[idx].target_type = ttype;
    appState.config.schedules[idx].target_id = tid;
}

export async function saveScheduleIdx(idx) {
    try {
        const item = appState.config.schedules[idx];
        const res = await apiCall("/api/schedules", "POST", item);
        const winInfo = res?.windows_sync;
        if (item.sync_to_windows && item.enabled) {
            if (winInfo && winInfo.success) {
                showToast(`已保存计划并同步至 Windows 任务计划: ${item.name}`, "#10b981");
            } else if (winInfo && !winInfo.success) {
                showToast(`已保存计划，但系统任务同步提示: ${winInfo.error || '权限不足'}`, "#f59e0b");
            } else {
                showToast(`已保存计划并托管至系统底层: ${item.name}`, "#10b981");
            }
        } else {
            showToast(`已保存定时计划: ${item.name}`, "#10b981");
        }
        refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function manuallyTriggerSchedule(schedId) {
    try {
        showToast("正在触发定时计划...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${encodeURIComponent(schedId)}/trigger`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功触发计划", "#10b981");
            focusRightSection("terminal");
            refreshState();
        } else {
            showToast(res?.error || "触发计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("触发计划失败: " + e.message, "#ef4444");
    }
}

export async function stopRunningSchedule(schedId) {
    try {
        showToast("正在中止定时计划...", "#f59e0b");
        const res = await apiCall(`/api/schedules/${encodeURIComponent(schedId)}/stop`, "POST");
        if (res && res.success) {
            showToast(res.message || "已发送中止指令", "#ef4444");
            refreshState();
        } else {
            showToast(res?.error || "中止计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("中止计划失败: " + e.message, "#ef4444");
    }
}

export async function syncScheduleToWindows(schedId) {
    try {
        showToast("正在同步注册至 Windows 任务计划程序...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/sync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功同步至 Windows 任务计划程序！", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "同步 Windows 任务计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("同步 Windows 任务计划失败: " + e.message, "#ef4444");
    }
}

export async function unsyncScheduleFromWindows(schedId) {
    try {
        showToast("正在从 Windows 任务计划程序移除...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/unsync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已从 Windows 任务计划注销", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "注销失败", "#ef4444");
        }
    } catch (e) {
        showToast("注销失败: " + e.message, "#ef4444");
    }
}

export async function addNewSchedule() {
    const q = getMainQueue();
    const newItem = {
        id: "sched_" + Math.random().toString(36).substring(2, 8),
        name: "每日定时清理",
        enabled: true,
        target_type: "queue",
        target_id: q.id,
        schedule_mode: "daily",
        daily_time: "20:00",
        interval_minutes: 240,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        post_action: "none",
        action_condition: "always",
        sync_to_windows: false,
        wake_to_run: true
    };
    await apiCall("/api/schedules", "POST", newItem);
    showToast("已新增定时规则", "#10b981");
    refreshState();
}

export async function deleteSchedule(id) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "删除定时计划",
            message: "确定要删除该定时触发规则吗？删除后该计划将停止自动执行。",
            confirmText: "删除规则",
            isDanger: true
        });
        if (!ok) return;
    }
    await apiCall(`/api/schedules/${id}`, "DELETE");
    showToast("已删除定时规则", "#10b981");
    refreshState();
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

        if (titleEl) titleEl.textContent = `[${item.tool_name || '任务'}] 终端留档日志`;
        if (badgeEl) {
            badgeEl.textContent = item.status === "completed" ? "正常完成" : (item.status === "failed" ? "异常退出" : (item.status === "stuck" ? "卡死拦截" : item.status));
            badgeEl.className = `tag ${item.status === "completed" ? "tag-active" : (item.status === "failed" || item.status === "stuck" ? "tag-danger" : "")}`;
        }
        if (metaFileEl) metaFileEl.textContent = `留档文件: ${item.log_path || '未生成'}`;
        if (metaDurEl) metaDurEl.textContent = `运行耗时: ${item.duration_seconds || 0}s | 启动时间: ${item.start_time || '-'}`;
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
