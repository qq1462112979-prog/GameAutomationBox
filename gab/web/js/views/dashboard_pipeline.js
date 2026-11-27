// 集中执行序列 (Pipeline) 编排、步骤弹窗与 Pointer Events 拖拽排序
import { appState, collapseMemory, saveCollapseMemory, isCollapsed } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import {
    escapeHtml,
    showToast,
    showConfirmDialog,
    openModal,
    closeModal,
    getToolAvatarHtml,
    getAdapterDisplayName,
    resolveToolExecutionMode,
    getExecutionModeMeta,
    buildCliCacheKey,
} from "../core/utils.js";
import { mountGabSelect, getGabSelectVal, renderGabSelectHtml, closeAllGabSelects } from "../ui/select.js";
import {
    renderFlowPickerHtml,
    mountFlowPicker,
    getFlowPickerVal,
    closeAllFlowPickers,
} from "../ui/flow_picker.js";
import { ICONS } from "../ui/icons.js";
import { animateDrawerToggle } from "../ui/motion.js";
import { getCliInspectionFromStorage, renderCliOptionsForContainer } from "./tools.js";
import { focusRightSection } from "./diagnostics.js";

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
    if (stepDragState) {
        pendingPipelineRender = true;
        return;
    }
    if (!force && isEditingPipelineTextInput(container)) {
        pendingPipelineRender = true;
        return;
    }
    pendingPipelineRender = false;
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
    if (pendingPipelineRender && !stepDragState) {
        setTimeout(() => {
            const container = document.getElementById("pipelineContainer");
            if (isEditingPipelineTextInput(container)) {
                return;
            }
            if (pendingPipelineRender && !stepDragState) {
                pendingPipelineRender = false;
                renderPipeline();
            }
        }, 0);
    }
}

export let stepDragState = null;
export let pendingPipelineRender = false;
export let suppressStepCardClick = false;

export function onStepPointerDown(e, idx) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .flow-picker, .pipeline-step-drawer")) {
        return;
    }

    const steps = getMainQueue().steps || [];
    if (steps.length < 2) return;

    const box = document.getElementById(`step_box_${idx}`);
    if (!box) return;

    const fromHandle = Boolean(e.target.closest(".step-drag-handle"));
    e.preventDefault();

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
    window.addEventListener("blur", onStepPointerCancel);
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
        closeAllFlowPickers();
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
    if (e.key === "Escape") cleanupStepDrag(true);
}

export function cleanupStepDrag(flushPending = true) {
    window.removeEventListener("pointermove", onStepPointerMove);
    window.removeEventListener("pointerup", onStepPointerUp);
    window.removeEventListener("pointercancel", onStepPointerCancel);
    window.removeEventListener("blur", onStepPointerCancel);
    window.removeEventListener("keydown", onStepDragKeyDown);

    if (stepDragState?.ghostEl) stepDragState.ghostEl.remove();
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

export function copyToolArgsToAddStepInput() {
    const toolId = getFlowPickerVal("addStepToolSelect");
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    const input = document.getElementById("addStepOverrideArgs");
    if (input) input.value = args;
    showToast("已复制当前脚本库参数", "#10b981");
}

export function onAddStepParamModeChange(val) {
    const isPreset = val === "preset";
    const presetNotice = document.getElementById("addStepPresetNotice");
    const customContainer = document.getElementById("addStepCustomContainer");
    if (presetNotice) presetNotice.classList.toggle("u-hidden", !isPreset);
    if (customContainer) customContainer.classList.toggle("u-hidden", isPreset);

    if (!isPreset) {
        const toolId = getFlowPickerVal("addStepToolSelect");
        const tool = (appState.config.tools || []).find(t => t.id === toolId);
        const argsInput = document.getElementById("addStepOverrideArgs");
        if (argsInput && tool && (argsInput.dataset.toolId !== tool.id || !argsInput.value)) {
            argsInput.value = tool.cli_args || tool.gui_args || "";
            argsInput.dataset.toolId = tool.id;
        }
    }
}

export function onCardDrawerClick(e, drawerKey) {
    if (suppressStepCardClick) {
        suppressStepCardClick = false;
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

export function openAddStepModal() {
    const tools = appState.config.tools || [];
    if (tools.length === 0) {
        showToast("请先在脚本库中添加脚本", "#ef4444");
        return;
    }

    const argsInput = document.getElementById("addStepOverrideArgs");
    if (argsInput) {
        argsInput.value = "";
        delete argsInput.dataset.toolId;
    }

    mountFlowPicker("addStepToolSelect", {
        mode: "tool",
        value: tools[0].id,
        fullWidth: true,
        onChange: () => onAddStepToolChange(),
    });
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
    const toolId = getFlowPickerVal("addStepToolSelect");
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    if (!tool) return;

    const execMode = resolveToolExecutionMode(tool);
    const execModeMeta = getExecutionModeMeta(execMode);
    const liveArgs = (execMode === "gui_observe" ? (tool.gui_args || tool.cli_args) : (tool.cli_args || tool.gui_args) || "").trim();

    const presetValEl = document.getElementById("addStepPresetVal");
    if (presetValEl) presetValEl.textContent = liveArgs || execModeMeta.emptyArgsLabel;

    const argsInput = document.getElementById("addStepOverrideArgs");
    if (argsInput && argsInput.dataset.toolId !== tool.id) {
        argsInput.value = liveArgs;
        argsInput.dataset.toolId = tool.id;
    }

    const preview = document.getElementById("addStepToolPreview");
    if (preview) {
        const game = (appState.config.games || []).find(g => g.id === tool.game_id);
        const gameName = game ? game.name : (tool.game_name || "未指定");
        const hasExecPath = Boolean((tool.cli_exec_path || tool.gui_exec_path || "").trim());
        preview.innerHTML = `
            ${getToolAvatarHtml(tool)}
            <div class="flex-1">
                <div class="title-13-primary">${escapeHtml(tool.name)} <span class="tag ${execModeMeta.tagClass}">${escapeHtml(execModeMeta.shortLabel)}</span></div>
                <div class="text-sub-115 mt-2px">
                    游戏：${escapeHtml(gameName)} · 适配器：${escapeHtml(getAdapterDisplayName(tool.adapter_id))} · 路径：${hasExecPath ? "已配置" : "未配置"}
                </div>
            </div>
        `;
    }

    try {
        const cacheKey = buildCliCacheKey(tool);
        let res = getCliInspectionFromStorage(cacheKey);
        if (!res) {
            res = execMode === "gui_observe"
                ? { execution_mode: "gui_observe", presets: [], options: [] }
                : await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: false,
                    execution_mode_override: tool.execution_mode_override || ""
                });
        }
        if (res && !res.execution_mode) res = { ...res, execution_mode: execMode };
        renderCliOptionsForContainer("addStepPresetsBox", "addStepOptionsBox", "addStepOverrideArgs", res);
    } catch (e) {
        // 静默
    }
}

export async function confirmAddStep() {
    const toolId = getFlowPickerVal("addStepToolSelect");
    if (!toolId) {
        showToast("请选择脚本", "#ef4444");
        return;
    }

    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const toolName = tool ? tool.name : toolId;
    const paramMode = getGabSelectVal("addStepParamModeSelect") || "preset";
    const overrideArgs = paramMode === "custom" ? (document.getElementById("addStepOverrideArgs")?.value || "") : "";
    const waitSeconds = parseInt(document.getElementById("addStepWaitSeconds")?.value || "10", 10);
    const enabled = document.getElementById("addStepEnabled") ? document.getElementById("addStepEnabled").checked : true;

    getMainQueue().steps.push({
        step_id: "step_" + Math.random().toString(36).substring(2, 8),
        tool_id: toolId,
        enabled,
        param_mode: paramMode,
        override_args: overrideArgs,
        use_gui_mode: false,
        wait_after_seconds: isNaN(waitSeconds) ? 10 : Math.max(0, waitSeconds)
    });
    await saveQueueChanges();
    renderPipeline();
    closeModal("addStepModal");
    showToast(`已添加步骤: ${toolName}`, "#10b981");
}

export async function saveQueueChanges(silent = false) {
    try {
        await apiCall("/api/queues", "POST", getMainQueue());
        if (!silent) showToast("已保存任务序列", "#10b981");
    } catch (e) {
        showToast("保存序列失败: " + e.message, "#ef4444");
    }
}

export async function startMainQueue(dryRun = false) {
    try {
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
