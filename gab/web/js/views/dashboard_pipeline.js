// 集中执行序列 (Pipeline) 编排与运行时状态主视图（聚合拖拽子模块与添加步骤弹窗子模块）
import { appState, collapseMemory, saveCollapseMemory, isCollapsed } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import {
    escapeHtml,
    showToast,
    showConfirmDialog,
    getToolAvatarHtml,
    resolveToolExecutionMode,
    getExecutionModeMeta,
} from "../core/utils.js";
import { renderGabSelectHtml } from "../ui/select.js";
import { renderFlowPickerHtml } from "../ui/flow_picker.js";
import { ICONS } from "../ui/icons.js";
import { animateDrawerToggle } from "../ui/motion.js";
import { focusRightSection } from "./diagnostics.js";
import {
    pipelineDragRuntime,
    isStepDragging,
    consumeSuppressStepCardClick,
    registerPipelineDragHooks,
} from "./dashboard_pipeline_dnd.js";
import { registerAddStepModalHooks } from "./dashboard_pipeline_modal.js";

export {
    onStepPointerDown,
    onStepPointerMove,
    onStepPointerUp,
    onStepPointerCancel,
    onStepDragKeyDown,
    cleanupStepDrag,
} from "./dashboard_pipeline_dnd.js";
export {
    copyToolArgsToAddStepInput,
    onAddStepParamModeChange,
    openAddStepModal,
    onAddStepToolChange,
    confirmAddStep,
} from "./dashboard_pipeline_modal.js";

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

const EDITABLE_TEXT_SELECTOR = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([readonly]), textarea';

function isEditingPipelineTextInput(container) {
    const activeEl = document.activeElement;
    return Boolean(container && activeEl && container.contains(activeEl) && activeEl.matches(EDITABLE_TEXT_SELECTOR));
}

export function renderPipeline(force = false) {
    const container = document.getElementById("pipelineContainer");
    if (isStepDragging()) {
        pipelineDragRuntime.pendingRender = true;
        return;
    }
    if (!force && isEditingPipelineTextInput(container)) {
        pipelineDragRuntime.pendingRender = true;
        return;
    }
    pipelineDragRuntime.pendingRender = false;
    const footerEl = document.getElementById("queueFooterControls");
    if (!container) return;
    const queue = getMainQueue();
    const tools = appState.config.tools || [];
    const toolsMap = {};
    tools.forEach(t => { toolsMap[t.id] = t; });

    const stepResults = (appState.queue_state && appState.queue_state.step_results) || [];
    const resultsByStepId = {};
    stepResults.forEach(r => { resultsByStepId[r.step_id] = r.status; });

    const addStepFooterHtml = `
    <div class="step-add-footer">
        <button class="btn btn-block step-add-btn" onclick="openAddStepModal()" title="添加步骤">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            <span>添加步骤</span>
        </button>
    </div>`;

    if (!queue.steps || queue.steps.length === 0) {
        container.innerHTML = `<div class="step-empty-box">序列为空，请添加步骤。</div>` + addStepFooterHtml;
    } else {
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
            const isPreset = stepParamMode === "preset";
            const execMode = resolveToolExecutionMode(tool);
            const execModeMeta = getExecutionModeMeta(execMode);
            const toolOverrideMode = (tool.config_override_mode || "sequence").toLowerCase();
            const hasCardBlackbox = Boolean(tool.config_override_enabled && toolOverrideMode === "blackbox" && Array.isArray(tool.blackbox_profile_files) && tool.blackbox_profile_files.length > 0);
            const hasCardTaskPreset = Boolean(tool.config_override_enabled && toolOverrideMode !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
            const cardPresetOnCount = hasCardTaskPreset ? tool.task_overrides.filter(t => t && t.enabled).length : 0;
            const liveToolArgs = ((step.use_gui_mode || execMode === "gui_observe") ? (tool.gui_args || tool.cli_args) : tool.cli_args) || "";

            const stepSelectHtml = renderFlowPickerHtml(`step_tool_sel_${idx}`, {
                mode: "tool",
                value: step.tool_id,
                compact: true,
                extraClass: "step-flow-picker",
                onChange: (val) => changeStepTool(idx, val),
            });

            let presetSummaryBadge = "";
            if (hasCardBlackbox) {
                presetSummaryBadge = `<span class="step-meta-pill is-preset">卡片黑盒 ${tool.blackbox_profile_files.length} 文件</span>`;
            } else if (hasCardTaskPreset) {
                presetSummaryBadge = `<span class="step-meta-pill is-preset">卡片预设 ${cardPresetOnCount}/${tool.task_overrides.length}</span>`;
            }

            const argsPreviewText = isPreset
                ? (liveToolArgs.trim() || execModeMeta.emptyArgsLabel)
                : ((step.override_args || "").trim() || "(空参数)");

            return `
            <div class="pipeline-step-box ${st}"
                 id="step_box_${idx}"
                 data-step-idx="${idx}"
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
                                <span class="step-mode-label ${isPreset ? "is-preset" : "is-custom"}" title="${escapeHtml(argsPreviewText)}">${isPreset ? "库预设参数" : "自定义参数"}</span>
                                ${presetSummaryBadge}
                                <span class="step-meta-wait">间隔 ${step.wait_after_seconds || 0}s</span>
                            </div>
                        </div>
                    </div>
                    <div class="step-row-actions">
                        ${statusBadge}
                        <button class="btn-icon danger" onclick="removeStep(${idx})" title="移除">${ICONS.trash}</button>
                        <input type="checkbox" class="gab-switch" ${step.enabled ? "checked" : ""} onchange="toggleStepEnabled(${idx}, this.checked)" title="启用/跳过">
                    </div>
                </div>
                <div id="${drawerKey}" class="pipeline-step-drawer step-drawer-body ${drawerCollapsed ? "u-hidden" : ""}" onclick="event.stopPropagation();">
                    <div class="step-drawer-row">
                        <label class="step-drawer-check" onclick="event.stopPropagation();" title="开启后可自定义当前步骤的启动参数；关闭则动态跟随脚本库默认启动参数">
                            <input type="checkbox" class="gab-switch" ${!isPreset ? "checked" : ""} onclick="event.stopPropagation();" onchange="setStepParamMode(${idx}, this.checked ? 'custom' : 'preset')">
                            <span class="step-drawer-check-txt ${!isPreset ? "is-custom" : ""}">覆盖参数</span>
                        </label>
                        <div class="step-args-wrap">
                            ${isPreset ? `
                                <input class="input font-mono step-args-input is-preset" readonly value="${escapeHtml(liveToolArgs || execModeMeta.emptyArgsLabel)}" title="当前跟随脚本库默认启动参数；开启左侧「覆盖参数」后可单步自定义">
                            ` : `
                                <input id="step_custom_args_${idx}" class="input font-mono step-args-input" value="${escapeHtml(step.override_args || "")}" oninput="onStepArgsInput(${idx}, this.value)" onchange="updateStepField(${idx}, 'override_args', this.value)" onblur="onStepInputBlur()" title="单步自定义启动参数，留空则不带任何参数启动" placeholder="输入自定义命令行参数，如 -o -c">
                                <button type="button" class="btn btn-sm step-copy-btn" title="将当前脚本库设置的参数复制到此输入框" onclick="fillStepWithToolArgs(${idx})">复制库参数</button>
                            `}
                        </div>
                        <div class="step-wait-wrap">
                            <span class="step-field-label">步间等待:</span>
                            <input type="number" class="input input-sm input-w-xs" min="0" max="3600" value="${step.wait_after_seconds}" onchange="updateStepField(${idx}, 'wait_after_seconds', Math.max(0, parseInt(this.value||0, 10) || 0))" onblur="onStepInputBlur()">
                            <span class="step-field-label">秒</span>
                        </div>
                    </div>
                </div>
            </div>`;
        }).join("");

        container.innerHTML = stepsHtml + addStepFooterHtml;
    }

    if (footerEl) {
        const qPost = queue.post_action || "none";
        const qCond = queue.action_condition || "on_success";
        const postSelHtml = renderGabSelectHtml(
            "queuePostActionSelect",
            POST_ACTION_OPTIONS,
            qPost,
            (val) => { queue.post_action = val; saveQueueChanges(true); },
            "w-175",
            "compact"
        );
        const condSelHtml = renderGabSelectHtml(
            "queueActionCondSelect",
            ACTION_CONDITION_OPTIONS,
            qCond,
            (val) => { queue.action_condition = val; saveQueueChanges(true); },
            "w-118",
            "compact"
        );
        footerEl.innerHTML = `
        <div class="queue-footer-bar">
            <span class="text-sub fw-600">序列结束后动作</span>
            <div class="flex-row flex-wrap gap-2">
                ${postSelHtml}
                ${condSelHtml}
            </div>
        </div>`;
    }
}

export function onStepArgsInput(idx, val) {
    const steps = getMainQueue().steps;
    if (steps && steps[idx]) {
        steps[idx].override_args = val;
    }
}

export function onStepInputBlur() {
    if (pipelineDragRuntime.pendingRender && !isStepDragging()) {
        setTimeout(() => {
            const container = document.getElementById("pipelineContainer");
            if (isEditingPipelineTextInput(container)) {
                return;
            }
            if (pipelineDragRuntime.pendingRender && !isStepDragging()) {
                pipelineDragRuntime.pendingRender = false;
                renderPipeline();
            }
        }, 0);
    }
}

export async function changeStepTool(idx, newToolId) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const step = queue.steps[idx];
    const changed = step.tool_id !== newToolId;
    step.tool_id = newToolId;

    const newTool = (appState.config.tools || []).find(t => t.id === newToolId);
    if (changed && step.param_mode === "custom" && newTool) {
        step.override_args = newTool.cli_args || newTool.gui_args || "";
    }

    await saveQueueChanges(true);
    renderPipeline(true);
    showToast(`步骤 ${idx + 1} 已切换为: ${newTool ? newTool.name : newToolId}`, "#10b981");
}

export async function setStepParamMode(idx, mode) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const step = queue.steps[idx];
    step.param_mode = mode;
    if (mode === "custom" && !step.override_args) {
        const tool = (appState.config.tools || []).find(t => t.id === step.tool_id);
        if (tool) step.override_args = tool.cli_args || tool.gui_args || "";
    }
    collapseMemory[`step_drawer_${step.step_id || idx}`] = false;
    saveCollapseMemory();
    renderPipeline(true);
    if (mode === "custom") {
        const customInput = document.getElementById(`step_custom_args_${idx}`);
        customInput?.focus();
    }
    await saveQueueChanges(true);
    showToast(mode === "preset" ? "步骤已设为跟随脚本库预设参数" : "步骤已设为自定义覆盖参数", "#10b981");
}

export function fillStepWithToolArgs(idx) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const tool = (appState.config.tools || []).find(t => t.id === queue.steps[idx].tool_id);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    queue.steps[idx].override_args = args;
    const el = document.getElementById(`step_custom_args_${idx}`);
    if (el) el.value = args;
    saveQueueChanges(true);
    showToast("已填入当前脚本库参数", "#10b981");
}

export function onCardDrawerClick(e, drawerKey) {
    if (consumeSuppressStepCardClick()) {
        return;
    }
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .flow-picker, .step-drag-handle, .pipeline-step-drawer")) {
        return;
    }
    toggleStepDrawer(drawerKey);
}

export function toggleStepDrawer(drawerKey) {
    const el = document.getElementById(drawerKey);
    if (!el) return;
    const isHidden = el.classList.contains("u-hidden") || el.style.display === "none";
    const shouldCollapse = !isHidden;
    const openDisplay = el.dataset.display || "";
    collapseMemory[drawerKey] = shouldCollapse;
    saveCollapseMemory();
    animateDrawerToggle(el, shouldCollapse, openDisplay);
}

export async function toggleStepEnabled(idx, val) {
    const step = getMainQueue().steps[idx];
    if (!step) return;
    step.enabled = val;
    await saveQueueChanges(true);
}

export async function updateStepField(idx, field, val) {
    const steps = getMainQueue().steps;
    if (!steps || !steps[idx]) return;
    steps[idx][field] = val;
    await saveQueueChanges(true);
    if (field === "wait_after_seconds" || field === "tool_id") {
        renderPipeline(true);
    }
}

export async function removeStep(idx) {
    if (appState.config.settings?.confirm_before_delete !== false) {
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
    renderPipeline(true);
}

export async function saveQueueChanges(silent = false) {
    try {
        await apiCall("/api/queues", "POST", getMainQueue());
        if (!silent) showToast("已保存任务序列", "#10b981");
    } catch (e) {
        showToast("保存序列失败: " + e.message, "#ef4444");
    }
}

export async function startMainQueue() {
    try {
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        const res = await apiCall(`/api/queues/${q.id}/start`, "POST");
        if (res.success) {
            showToast(res.message, "#10b981");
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

registerPipelineDragHooks({ getMainQueue, renderPipeline, saveQueueChanges });
registerAddStepModalHooks({ getMainQueue, renderPipeline, saveQueueChanges });
