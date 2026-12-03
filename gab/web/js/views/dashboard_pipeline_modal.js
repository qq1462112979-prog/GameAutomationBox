// 集中执行序列：添加步骤弹窗 (#addStepModal) 控制器
import { appState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import {
    escapeHtml,
    showToast,
    openModal,
    closeModal,
    getToolAvatarHtml,
    getAdapterDisplayName,
    resolveToolExecutionMode,
    getExecutionModeMeta,
    buildCliCacheKey,
} from "../core/utils.js";
import { mountGabSelect, getGabSelectVal } from "../ui/select.js";
import { mountFlowPicker, getFlowPickerVal } from "../ui/flow_picker.js";
import { getCliInspectionFromStorage, renderCliOptionsForContainer } from "./tools.js";

let _hooks = {
    getMainQueue: null,
    renderPipeline: null,
    saveQueueChanges: null,
};

export function registerAddStepModalHooks(hooks) {
    _hooks = { ..._hooks, ...hooks };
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
    } catch {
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

    if (!_hooks.getMainQueue) return;
    _hooks.getMainQueue().steps.push({
        step_id: "step_" + Math.random().toString(36).substring(2, 8),
        tool_id: toolId,
        enabled,
        param_mode: paramMode,
        override_args: overrideArgs,
        use_gui_mode: false,
        wait_after_seconds: isNaN(waitSeconds) ? 10 : Math.max(0, waitSeconds)
    });
    if (_hooks.saveQueueChanges) await _hooks.saveQueueChanges();
    if (_hooks.renderPipeline) _hooks.renderPipeline();
    closeModal("addStepModal");
    showToast(`已添加步骤: ${toolName}`, "#10b981");
}
