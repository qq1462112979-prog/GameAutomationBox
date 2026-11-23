// GameAutomationBox (GAB) - 第三方工具内部任务序列探测、编辑与步骤临时覆写弹窗
import { appState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, closeModal, showConfirmDialog, getAdapterDisplayName, resolveToolExecutionMode } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { animateTabEnter } from "../ui/motion.js";

const cfgModalState = {
    mode: "tool", // "tool" | "step"
    toolId: "",
    stepIdx: -1,
    instanceId: "",
    sequenceKey: "",
    probeData: null,
    diskTasks: [],
    tasks: [],
    snapshots: [],
    activeTab: "sequence", // "sequence" | "blackbox" | "files"
    editingFileKey: "",
    editingFileRaw: "",
    editingFileFmt: "json",
    editingFilePath: ""
};

function _overlayTasksFromSource(probedTasks, source) {
    const saved = Array.isArray(source?.task_overrides) ? source.task_overrides : [];
    if (!source?.config_override_enabled || saved.length === 0) {
        return probedTasks.map(t => ({ ...t }));
    }
    const byId = new Map();
    probedTasks.forEach(t => byId.set(String(t.id), t));

    const merged = [];
    const seen = new Set();
    saved.forEach(ov => {
        const sid = String(ov?.id || ov?.name || "");
        if (!sid || seen.has(sid)) return;
        const live = byId.get(sid);
        if (!live) return;
        seen.add(sid);
        merged.push({
            ...live,
            enabled: Boolean(ov.enabled)
        });
    });
    probedTasks.forEach(t => {
        const sid = String(t.id);
        if (!seen.has(sid)) {
            merged.push({ ...t });
        }
    });
    return merged.map((item, idx) => ({ ...item, order: idx }));
}

function _getActiveOverlaySource(instanceId = cfgModalState.instanceId) {
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!tool) return null;
    const targetInst = instanceId || "";
    if (cfgModalState.mode === "step") {
        const queue = (appState.config.queues || [])[0];
        const step = cfgModalState.stepIdx >= 0 ? queue?.steps?.[cfgModalState.stepIdx] : null;
        if (step?.config_override_enabled && Array.isArray(step.task_overrides) && step.task_overrides.length > 0) {
            return (!targetInst || (step.config_instance_id || "") === targetInst) ? step : null;
        }
    }
    if (tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0) {
        return (!targetInst || (tool.config_instance_id || "") === targetInst) ? tool : null;
    }
    return null;
}

export async function openToolConfigModal(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    if (!tool) {
        showToast("未找到指定工具", "#ef4444");
        return;
    }
    const overrideMode = (tool.config_override_mode || "sequence").toLowerCase();
    const hasCardPreset = Boolean(tool.config_override_enabled && overrideMode !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    cfgModalState.mode = "tool";
    cfgModalState.toolId = toolId;
    cfgModalState.stepIdx = -1;
    cfgModalState.instanceId = hasCardPreset ? (tool.config_instance_id || "") : "";
    cfgModalState.sequenceKey = hasCardPreset ? (tool.config_sequence_key || "") : "";
    cfgModalState.activeTab = overrideMode === "blackbox" ? "blackbox" : "auto";
    cfgModalState.editingFileKey = "";

    const modal = document.getElementById("toolConfigModal");
    if (!modal) return;
    modal.classList.add("open");
    await _loadToolConfigModalData(hasCardPreset ? tool : null);
}

export async function openStepTaskOverrideModal(stepIdx, getQueueFn) {
    const queue = typeof getQueueFn === "function" ? getQueueFn() : (appState.config.queues || [])[0];
    const step = queue?.steps?.[stepIdx];
    if (!step) {
        showToast("未找到指定序列步骤", "#ef4444");
        return;
    }
    const tool = (appState.config.tools || []).find(t => t.id === step.tool_id);
    if (!tool) {
        showToast("未找到步骤关联的脚本工具", "#ef4444");
        return;
    }

    const hasStepOv = Boolean(step.config_override_enabled && Array.isArray(step.task_overrides) && step.task_overrides.length > 0);
    const hasCardPreset = Boolean(tool.config_override_enabled && (tool.config_override_mode || "sequence") !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const initialSource = hasStepOv ? step : (hasCardPreset ? tool : null);

    cfgModalState.mode = "step";
    cfgModalState.toolId = tool.id;
    cfgModalState.stepIdx = stepIdx;
    cfgModalState.instanceId = initialSource ? (initialSource.config_instance_id || "") : "";
    cfgModalState.sequenceKey = initialSource ? (initialSource.config_sequence_key || "") : "";
    cfgModalState.activeTab = "sequence";
    cfgModalState.editingFileKey = "";

    const modal = document.getElementById("toolConfigModal");
    if (!modal) return;
    modal.classList.add("open");
    await _loadToolConfigModalData(initialSource);
}

async function _loadToolConfigModalData(overlaySource = null) {
    const bodyEl = document.getElementById("toolConfigModalBody");
    const titleEl = document.getElementById("toolConfigModalTitle");
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!bodyEl || !tool) return;

    if (titleEl) {
        titleEl.textContent = cfgModalState.mode === "step"
            ? `[步骤 ${cfgModalState.stepIdx + 1}] ${tool.name} · 临时任务序列覆写`
            : `[${tool.name}] 运行配置沙盒预设与只读档案`;
    }

    bodyEl.innerHTML = `<div class="cfg-loading-box">正在探测本地配置文件与任务序列...</div>`;

    try {
        const qs = new URLSearchParams();
        if (cfgModalState.instanceId) qs.set("instance_id", cfgModalState.instanceId);
        if (cfgModalState.sequenceKey) qs.set("sequence_key", cfgModalState.sequenceKey);
        const query = qs.toString() ? `?${qs.toString()}` : "";
        const [schemaRes, snapRes] = await Promise.all([
            apiCall(`/api/tools/${encodeURIComponent(tool.id)}/config-schema${query}`),
            cfgModalState.mode === "tool"
                ? apiCall(`/api/tools/${encodeURIComponent(tool.id)}/config-snapshots`).catch(() => ({ snapshots: [] }))
                : Promise.resolve({ snapshots: [] })
        ]);

        const data = schemaRes?.data || {};
        const seq = data.task_sequence || {};
        cfgModalState.probeData = data;
        cfgModalState.instanceId = seq.instance_id || cfgModalState.instanceId || "";
        cfgModalState.sequenceKey = seq.sequence_key || cfgModalState.sequenceKey || "";
        cfgModalState.snapshots = snapRes?.snapshots || [];

        const rawTasks = Array.isArray(seq.tasks) ? seq.tasks : [];
        cfgModalState.diskTasks = rawTasks.map((t, idx) => ({ ...t, order: idx }));
        if (overlaySource) {
            cfgModalState.tasks = _overlayTasksFromSource(rawTasks, overlaySource);
        } else {
            cfgModalState.tasks = rawTasks.map((t, idx) => ({ ...t, order: idx }));
        }

        if (cfgModalState.mode === "tool" && cfgModalState.activeTab === "auto") {
            cfgModalState.activeTab = (seq.found || rawTasks.length > 0) ? "sequence" : "blackbox";
        }
        renderToolConfigModalBody();
    } catch (e) {
        bodyEl.innerHTML = `<div class="cfg-error-box">探测配置失败: ${escapeHtml(e.message)}</div>`;
    }
}

export async function switchToolConfigInstance(instanceId) {
    cfgModalState.instanceId = instanceId || "";
    const overlaySrc = _getActiveOverlaySource(cfgModalState.instanceId);
    await _loadToolConfigModalData(overlaySrc);
}

export function switchToolConfigModalTab(tabName) {
    const allowed = new Set(["sequence", "blackbox", "files"]);
    const nextTab = allowed.has(tabName) ? tabName : "sequence";
    const changed = cfgModalState.activeTab !== nextTab;
    cfgModalState.activeTab = nextTab;
    renderToolConfigModalBody();
    if (changed) {
        animateTabEnter(document.getElementById("cfgModalTabPane"));
    }
}

export function syncToolConfigFromDisk() {
    cfgModalState.tasks = (cfgModalState.diskTasks || []).map((t, idx) => ({ ...t, order: idx }));
    renderToolConfigModalBody();
    showToast("已从当前磁盘配置载入最新状态（尚未覆盖保存卡片预设）", "#10b981");
}

export function toggleConfigTaskItem(idx, checked) {
    if (idx < 0 || idx >= cfgModalState.tasks.length) return;
    cfgModalState.tasks[idx].enabled = Boolean(checked);
    _updateTaskStatsOnly();
}

export function toggleAllConfigTasks(enableAll) {
    cfgModalState.tasks.forEach(t => { t.enabled = Boolean(enableAll); });
    renderToolConfigModalBody();
}

export function moveConfigTaskItem(idx, delta) {
    const targetIdx = idx + delta;
    if (idx < 0 || idx >= cfgModalState.tasks.length || targetIdx < 0 || targetIdx >= cfgModalState.tasks.length) {
        return;
    }
    const list = cfgModalState.tasks;
    const [moved] = list.splice(idx, 1);
    list.splice(targetIdx, 0, moved);
    list.forEach((item, i) => { item.order = i; });
    renderToolConfigModalBody();
}

function _updateTaskStatsOnly() {
    const el = document.getElementById("cfgSeqStatsBadge");
    if (!el) return;
    const total = cfgModalState.tasks.length;
    const onCount = cfgModalState.tasks.filter(t => t.enabled).length;
    el.textContent = `已启用 ${onCount}/${total}`;
}

export async function saveToolConfigSequenceModal() {
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!tool) return;

    const serializedTasks = cfgModalState.tasks.map(t => ({
        id: t.id,
        name: t.name,
        label: t.label,
        enabled: Boolean(t.enabled)
    }));

    if (cfgModalState.mode === "step") {
        const queue = (appState.config.queues || [])[0];
        const step = queue?.steps?.[cfgModalState.stepIdx];
        if (!step) return;
        step.config_override_enabled = true;
        step.config_sequence_key = cfgModalState.sequenceKey || "";
        step.config_instance_id = cfgModalState.instanceId || "";
        step.task_overrides = serializedTasks;
        if (typeof window.saveQueueChanges === "function") {
            await window.saveQueueChanges(true);
        }
        if (typeof window.renderPipeline === "function") {
            window.renderPipeline();
        }
        closeModal("toolConfigModal");
        showToast("已保存本步骤临时任务序列覆写（运行前快照、结束后自动还原）", "#10b981");
        return;
    }

    const cliHint = String(cfgModalState.probeData?.task_sequence?.cli_instance_hint || "").trim();
    const argField = resolveToolExecutionMode(tool) === "gui_observe" ? "gui_args" : "cli_args";
    const payload = {
        config_override_enabled: true,
        instance_id: cfgModalState.instanceId || "",
        sequence_key: cfgModalState.sequenceKey || "",
        tasks: serializedTasks,
        ...(cliHint ? { [argField]: cliHint } : {})
    };

    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tool.id)}/preset-sequence`, "POST", payload);
        if (res.success) {
            await refreshState();
            closeModal("toolConfigModal");
            showToast(
                cliHint
                    ? `已保存 [${tool.name}] 卡片序列预设并回填启动参数（${cliHint}）`
                    : `已保存 [${tool.name}] 卡片序列预设（不动源文件，运行前快照、结束后自动还原）`,
                "#10b981"
            );
        } else {
            showToast(res.error || "保存卡片预设失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存卡片序列预设失败: " + e.message, "#ef4444");
    }
}

export async function clearToolCardPresetOverride(targetToolId = "", reloadModal = false) {
    const tid = targetToolId || cfgModalState.toolId;
    if (!tid) return;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tid)}/preset-sequence`, "POST", {
            config_override_enabled: false,
            instance_id: "",
            sequence_key: "",
            tasks: []
        });
        if (res.success) {
            await refreshState();
            showToast("已清除本卡序列预设，恢复跟随工具本地配置", "#10b981");
            if (reloadModal && cfgModalState.mode === "tool" && cfgModalState.toolId === tid) {
                cfgModalState.instanceId = "";
                cfgModalState.sequenceKey = "";
                await _loadToolConfigModalData(null);
            }
        } else {
            showToast(res.error || "清除卡片预设失败", "#ef4444");
        }
    } catch (e) {
        showToast("清除卡片预设失败: " + e.message, "#ef4444");
    }
}

export async function clearStepTaskOverrideFromModal() {
    if (cfgModalState.mode !== "step") return;
    const queue = (appState.config.queues || [])[0];
    const step = queue?.steps?.[cfgModalState.stepIdx];
    if (!step) return;
    step.config_override_enabled = false;
    step.config_instance_id = "";
    step.config_sequence_key = "";
    step.task_overrides = [];
    if (typeof window.saveQueueChanges === "function") {
        await window.saveQueueChanges(true);
    }
    if (typeof window.renderPipeline === "function") {
        window.renderPipeline();
    }
    closeModal("toolConfigModal");
    showToast("已清除步骤覆写，该步骤将跟随卡片预设或工具本地配置", "#10b981");
}

export async function clearStepTaskOverrideDirect(stepIdx) {
    const queue = (appState.config.queues || [])[0];
    const step = queue?.steps?.[stepIdx];
    if (!step) return;
    step.config_override_enabled = false;
    step.config_instance_id = "";
    step.config_sequence_key = "";
    step.task_overrides = [];
    if (typeof window.saveQueueChanges === "function") {
        await window.saveQueueChanges(true);
    }
    if (typeof window.renderPipeline === "function") {
        window.renderPipeline();
    }
    showToast("已清除步骤覆写，恢复跟随卡片预设或工具配置", "#10b981");
}

export async function openConfigFileSlotPreview(slotKey) {
    const toolId = cfgModalState.toolId;
    if (!toolId || !slotKey) return;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(toolId)}/config-file?key=${encodeURIComponent(slotKey)}`);
        if (!res.success) {
            showToast(res.error || "读取配置文件失败", "#ef4444");
            return;
        }
        cfgModalState.editingFileKey = slotKey;
        cfgModalState.editingFileRaw = res.raw_text || "";
        cfgModalState.editingFileFmt = res.format || "json";
        cfgModalState.editingFilePath = res.path || "";
        renderToolConfigModalBody();
    } catch (e) {
        showToast("读取配置文件失败: " + e.message, "#ef4444");
    }
}

export function closeConfigFileSlotPreview() {
    cfgModalState.editingFileKey = "";
    cfgModalState.editingFileRaw = "";
    renderToolConfigModalBody();
}

export async function copyConfigFileSlotContent() {
    const text = cfgModalState.editingFileRaw || "";
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        showToast("已复制配置文件内容到剪贴板", "#10b981");
    } catch (e) {
        showToast("复制失败，请手动在预览框中选中复制", "#f59e0b");
    }
}

export async function captureToolBlackboxProfile(useExistingCaptured = false) {
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!tool) return;
    let relPaths = [];
    if (useExistingCaptured && Array.isArray(tool.blackbox_profile_files) && tool.blackbox_profile_files.length > 0) {
        relPaths = tool.blackbox_profile_files.map(f => f.rel_path).filter(Boolean);
    } else {
        const checked = Array.from(document.querySelectorAll(".cfg-bb-chk:checked")).map(el => el.value);
        const custom = String(document.getElementById("cfgBlackboxCustomPaths")?.value || "")
            .split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
        relPaths = Array.from(new Set([...checked, ...custom]));
    }
    if (relPaths.length === 0) {
        showToast("请至少勾选一个配置槽位或填写相对路径", "#f59e0b");
        return;
    }
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tool.id)}/blackbox-profile`, "POST", { rel_paths: relPaths });
        if (!res.success) {
            showToast(res.error || "捕获黑盒模板失败", "#ef4444");
            return;
        }
        await refreshState();
        showToast(`已捕获 ${relPaths.length} 个文件为黑盒模板（不动原文件）`, "#10b981");
        await _loadToolConfigModalData(null);
    } catch (e) {
        showToast("捕获黑盒模板失败: " + e.message, "#ef4444");
    }
}

export async function clearToolBlackboxProfile(targetToolId = "", reloadModal = false) {
    const tid = targetToolId || cfgModalState.toolId;
    if (!tid) return;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tid)}/blackbox-profile`, "DELETE");
        if (!res.success) {
            showToast(res.error || "清除黑盒模板失败", "#ef4444");
            return;
        }
        await refreshState();
        showToast("已清除本卡黑盒配置模板", "#10b981");
        if (reloadModal && cfgModalState.mode === "tool" && cfgModalState.toolId === tid) {
            await _loadToolConfigModalData(_getActiveOverlaySource(cfgModalState.instanceId));
        }
    } catch (e) {
        showToast("清除黑盒模板失败: " + e.message, "#ef4444");
    }
}

export async function restoreToolConfigBackupSnapshot(snapshotId) {
    const ok = await showConfirmDialog({
        title: "还原配置备份快照",
        message: `确定将本地配置文件回滚至快照 [${snapshotId}] 的状态吗？`,
        confirmText: "确认还原",
        isDanger: false
    });
    if (!ok) return;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(cfgModalState.toolId)}/config-snapshots/${encodeURIComponent(snapshotId)}/restore`, "POST");
        if (!res.success) {
            showToast(res.error || "还原失败", "#ef4444");
            return;
        }
        showToast(`已从快照还原: ${(res.restored_files || []).join(", ")}`, "#10b981");
        await _loadToolConfigModalData();
    } catch (e) {
        showToast("还原快照失败: " + e.message, "#ef4444");
    }
}

function _renderBlackboxProfileTab(tool, data) {
    const configFiles = data.config_files || [];
    const bbStatus = data.blackbox_status || [];
    const isActive = Boolean(tool.config_override_enabled && (tool.config_override_mode || "sequence").toLowerCase() === "blackbox" && bbStatus.length > 0);
    const statusMap = {
        matched: ["与磁盘一致", "tag-active"],
        modified: ["与磁盘有差异", ""],
        missing: ["磁盘文件缺失", "tag-danger"]
    };
    const existingSet = new Set((tool.blackbox_profile_files || []).map(f => f.rel_path));
    const declaredPaths = new Set(configFiles.map(cf => cf.path));
    const extraCustom = Array.from(existingSet).filter(p => !declaredPaths.has(p)).join(", ");

    const capturedHtml = bbStatus.length > 0 ? `
        <div class="cfg-seq-toolbar">
            <span class="tag ${isActive ? 'tag-primary' : ''} adapter-tag-sm">${isActive ? `已启用黑盒模板 (${bbStatus.length})` : `已捕获 ${bbStatus.length} 个文件`}</span>
            <div class="cfg-btn-group">
                <button type="button" class="btn btn-sm" onclick="captureToolBlackboxProfile(true)">重新捕获磁盘</button>
                <button type="button" class="btn btn-sm" onclick="clearToolBlackboxProfile('${escapeHtml(tool.id)}', true)">清除模板</button>
            </div>
        </div>
        <div class="cfg-file-list">${bbStatus.map(item => {
            const [stText, stCls] = statusMap[item.status] || [item.status || "异常", "tag-danger"];
            return `
            <div class="cfg-file-row">
                <div class="cfg-file-info">
                    <div class="cfg-file-title-row"><code>${escapeHtml(item.rel_path)}</code><span class="tag adapter-tag-sm ${stCls}">${stText}</span></div>
                    <div class="cfg-file-path-row"><span>${Math.max(1, Math.round((item.size_bytes || 0) / 1024))} KB</span>${item.captured_at ? `<span class="cfg-muted-inline">捕获于 ${escapeHtml(item.captured_at)}</span>` : ""}</div>
                </div>
            </div>`;
        }).join("")}</div>` : "";

    const slotsHtml = configFiles.length > 0
        ? configFiles.map(cf => {
            const checked = existingSet.size > 0 ? existingSet.has(cf.path) : cf.exists;
            return `
            <label class="cfg-blackbox-chk">
                <span class="cfg-blackbox-chk-main">
                    <input type="checkbox" class="cfg-bb-chk" value="${escapeHtml(cf.path || "")}" ${checked ? 'checked' : ''} ${!cf.exists ? 'disabled' : ''}>
                    <strong>${escapeHtml(cf.label || cf.key)}</strong>
                    <code>${escapeHtml(cf.path || "")}</code>
                </span>
                <span class="tag ${cf.exists ? 'tag-active' : ''} adapter-tag-sm">${cf.exists ? '可捕获' : '未找到'}</span>
            </label>`;
        }).join("")
        : `<div class="cfg-empty-box">未预声明配置槽位，可在下方填写工具目录内的任意相对配置文件路径。</div>`;

    return `
        <div class="cfg-files-section">
            ${capturedHtml}
            <div class="cfg-section-subtitle">从工具当前磁盘配置捕获为黑盒模板（运行前快照替换，结束后无损还原）</div>
            <div class="cfg-file-list">${slotsHtml}</div>
            <input id="cfgBlackboxCustomPaths" class="input font-mono" value="${escapeHtml(extraCustom)}" placeholder="自定义相对路径（可选，逗号分隔，如 config/settings.json, profile.ini）">
            <div class="cfg-modal-footer">
                <span class="cfg-muted-inline">只读捕获，不改动原工具文件</span>
                <div class="cfg-btn-group">
                    <button type="button" class="btn" onclick="closeModal('toolConfigModal')">关闭</button>
                    <button type="button" class="btn btn-primary" onclick="captureToolBlackboxProfile(false)" ${!tool.root_dir ? 'disabled' : ''}>${ICONS.save}<span>捕获当前磁盘配置</span></button>
                </div>
            </div>
        </div>`;
}

export function renderToolConfigModalBody() {
    const bodyEl = document.getElementById("toolConfigModalBody");
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!bodyEl || !tool) return;

    const data = cfgModalState.probeData || {};
    const seq = data.task_sequence || {};
    const instances = seq.instances || [];
    const tasks = cfgModalState.tasks || [];
    const diskTasks = cfgModalState.diskTasks || [];
    const configFiles = data.config_files || [];
    const snapshots = cfgModalState.snapshots || [];
    const isStepMode = cfgModalState.mode === "step";
    const activePids = Array.isArray(data.active_pids) ? data.active_pids : [];
    const enabledCount = tasks.filter(t => t.enabled).length;
    const overrideMode = (tool.config_override_mode || "sequence").toLowerCase();
    const hasCardPreset = Boolean(tool.config_override_enabled && overrideMode !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const hasCardBlackbox = Boolean(tool.config_override_enabled && overrideMode === "blackbox" && Array.isArray(tool.blackbox_profile_files) && tool.blackbox_profile_files.length > 0);
    const stepToolHasPreset = isStepMode && hasCardPreset;

    const processWarnHtml = activePids.length > 0 ? `
        <div class="cfg-mode-banner is-warn">
            <span class="cfg-banner-dot"></span>
            <div class="cfg-banner-text"><strong>工具正在运行 (PID: ${escapeHtml(activePids.join(", "))})：</strong>界面未保存的改动可能尚未写入磁盘。</div>
        </div>` : "";

    const bannerText = isStepMode
        ? `<strong>当前步骤覆写：</strong>运行结束后自动还原原配置。${stepToolHasPreset ? "（已加载卡片预设）" : ""}`
        : (hasCardBlackbox
            ? `<strong>黑盒模板生效中：</strong>共 ${tool.blackbox_profile_files.length} 个文件，运行结束后自动还原。`
            : (hasCardPreset
                ? `<strong>卡片序列预设生效中：</strong>仅保存于本卡，运行结束后自动还原。`
                : `配置仅保存于当前卡片，运行前临时覆写、结束后自动还原，不改动原工具文件。`));

    const tabsNavHtml = !isStepMode ? `
        <div class="cfg-subtabs-bar">
            <button type="button" class="cfg-subtab-btn ${cfgModalState.activeTab === 'sequence' ? 'active' : ''}" onclick="switchToolConfigModalTab('sequence')"><span>任务序列 (${tasks.length})</span></button>
            <button type="button" class="cfg-subtab-btn ${cfgModalState.activeTab === 'blackbox' ? 'active' : ''}" onclick="switchToolConfigModalTab('blackbox')"><span>黑盒模板 (${(tool.blackbox_profile_files || []).length})</span></button>
            <button type="button" class="cfg-subtab-btn ${cfgModalState.activeTab === 'files' ? 'active' : ''}" onclick="switchToolConfigModalTab('files')"><span>只读槽位 (${configFiles.length}) &amp; 快照 (${snapshots.length})</span></button>
        </div>` : "";

    let mainSectionHtml = "";
    if (cfgModalState.activeTab === "blackbox" && !isStepMode) {
        mainSectionHtml = _renderBlackboxProfileTab(tool, data);
    } else if (cfgModalState.activeTab === "files" && !isStepMode) {
        const filesHtml = configFiles.length === 0
            ? `<div class="cfg-empty-box">当前适配器未声明配置文件槽位。</div>`
            : configFiles.map(cf => `
                <div class="cfg-file-row">
                    <div class="cfg-file-info">
                        <div class="cfg-file-title-row">
                            <span class="tag adapter-tag-sm">${escapeHtml((cf.format || "json").toUpperCase())}</span>
                            <strong>${escapeHtml(cf.label || cf.key)}</strong>
                            <span class="tag ${cf.valid ? 'tag-active' : (cf.exists ? 'tag-danger' : '')} adapter-tag-sm">${cf.valid ? '有效' : (cf.exists ? '解析失败' : '未找到')}</span>
                        </div>
                        <div class="cfg-file-path-row"><code>${escapeHtml(cf.path || "")}</code>${cf.exists ? `<span class="cfg-muted-inline">${Math.max(1, Math.round((cf.size_bytes || 0) / 1024))} KB</span>` : ""}${cf.error ? `<span class="cfg-err-inline">${escapeHtml(cf.error)}</span>` : ""}</div>
                    </div>
                    ${cf.exists ? `<button type="button" class="btn btn-sm" onclick="openConfigFileSlotPreview('${escapeHtml(cf.key)}')">只读预览</button>` : ""}
                </div>`).join("");
        const previewHtml = cfgModalState.editingFileKey ? `
            <div class="cfg-raw-editor-box">
                <div class="cfg-raw-editor-head">
                    <span>只读预览: <code>${escapeHtml(cfgModalState.editingFilePath)}</code> (${escapeHtml(cfgModalState.editingFileFmt.toUpperCase())})</span>
                    <div class="cfg-btn-group">
                        <button type="button" class="btn btn-sm" onclick="copyConfigFileSlotContent()">复制内容</button>
                        <button type="button" class="btn btn-sm" onclick="closeConfigFileSlotPreview()">收起</button>
                    </div>
                </div>
                <textarea id="cfgFileRawTextarea" class="input font-mono cfg-raw-textarea" readonly>${escapeHtml(cfgModalState.editingFileRaw)}</textarea>
            </div>` : "";
        const snapsHtml = snapshots.length === 0
            ? `<div class="cfg-empty-box">暂无保留的配置快照。</div>`
            : snapshots.map(sp => `
                <div class="cfg-file-row">
                    <div class="cfg-file-info">
                        <div class="cfg-file-title-row"><span class="tag adapter-tag-sm">${escapeHtml(sp.kind === "override" ? "运行沙盒" : "历史备份")}</span><code>${escapeHtml(sp.snapshot_id)}</code><span class="cfg-muted-inline">${escapeHtml(sp.created_at || "")}</span></div>
                        <div class="cfg-file-path-row"><span>${escapeHtml(sp.note || "")}</span><span class="cfg-muted-inline">(${escapeHtml((sp.files || []).join(", "))})</span></div>
                    </div>
                    <button type="button" class="btn btn-sm" onclick="restoreToolConfigBackupSnapshot('${escapeHtml(sp.snapshot_id)}')">回滚还原</button>
                </div>`).join("");
        mainSectionHtml = `<div class="cfg-files-section"><div class="cfg-section-subtitle">配置文件槽位（只读）</div><div class="cfg-file-list">${filesHtml}</div>${previewHtml}<div class="cfg-section-subtitle cfg-section-mt">快照回滚与自愈记录</div><div class="cfg-file-list">${snapsHtml}</div></div>`;
    } else {
        const diskDiffMap = new Map(diskTasks.map((dt, idx) => [String(dt.id), { enabled: Boolean(dt.enabled), order: idx }]));
        const hasAnyDiskDiff = diskTasks.length !== tasks.length || tasks.some((t, idx) => {
            const d = diskDiffMap.get(String(t.id));
            return !d || d.enabled !== Boolean(t.enabled) || d.order !== idx;
        });
        const instancesHtml = instances.length > 0 ? `
            <div class="cfg-instance-bar">
                <span class="cfg-instance-label">账号/实例:</span>
                <div class="cfg-instance-tabs">${instances.map(inst => `<button type="button" class="cfg-instance-tab ${String(inst.id) === String(cfgModalState.instanceId) ? 'active' : ''}" onclick="switchToolConfigInstance('${escapeHtml(inst.id)}')">${inst.active ? `<span class="cfg-active-dot" title="当前工具默认激活实例"></span>` : ""}<span>${escapeHtml(inst.label || inst.id)}</span></button>`).join("")}</div>
                ${seq.cli_instance_hint ? `<code class="cfg-cli-hint">${escapeHtml(seq.cli_instance_hint)}</code>` : ""}
            </div>` : "";
        const seqBodyHtml = !seq.found
            ? `<div class="cfg-empty-box">${escapeHtml(seq.error || "未探测到结构化任务序列；可切换「黑盒模板」标签页适配任意异构脚本。")}</div>`
            : `
            <div class="cfg-seq-toolbar">
                <div class="cfg-btn-group"><span id="cfgSeqStatsBadge" class="tag tag-active">已启用 ${enabledCount}/${tasks.length}</span>${seq.source_path ? `<code class="cfg-source-chip">${escapeHtml(seq.source_path)}</code>` : ""}</div>
                <div class="cfg-btn-group">
                    ${hasAnyDiskDiff ? `<button type="button" class="btn btn-sm" onclick="syncToolConfigFromDisk()">从磁盘同步</button>` : ""}
                    <button type="button" class="btn btn-sm" onclick="toggleAllConfigTasks(true)">全选</button>
                    <button type="button" class="btn btn-sm" onclick="toggleAllConfigTasks(false)">全不选</button>
                    <button type="button" class="btn btn-sm" onclick="switchToolConfigInstance('${escapeHtml(cfgModalState.instanceId)}')">${ICONS.refresh}<span>重探</span></button>
                </div>
            </div>
            <div class="cfg-seq-list">
                ${tasks.length === 0 ? `<div class="cfg-empty-box">该实例当前没有配置任务条目。</div>` : tasks.map((t, idx) => {
                    const diskInfo = diskDiffMap.get(String(t.id));
                    const diffBadges = !diskInfo
                        ? `<span class="cfg-diff-badge is-missing">磁盘未发现</span>`
                        : `${diskInfo.enabled !== Boolean(t.enabled) ? `<span class="cfg-diff-badge">与磁盘不同(${diskInfo.enabled ? "开" : "关"})</span>` : ""}${diskInfo.order !== idx ? `<span class="cfg-diff-badge">磁盘#${diskInfo.order + 1}</span>` : ""}`;
                    return `
                    <div class="cfg-seq-item ${t.enabled ? 'is-enabled' : 'is-disabled'}">
                        <div class="cfg-seq-order-controls">
                            <button type="button" class="btn-icon cfg-move-btn" onclick="moveConfigTaskItem(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="上移">${ICONS.up}</button>
                            <span class="cfg-seq-idx">${String(idx + 1).padStart(2, "0")}</span>
                            <button type="button" class="btn-icon cfg-move-btn" onclick="moveConfigTaskItem(${idx}, 1)" ${idx === tasks.length - 1 ? 'disabled' : ''} title="下移">${ICONS.down}</button>
                        </div>
                        <label class="cfg-seq-switch-wrap"><input type="checkbox" class="gab-switch" ${t.enabled ? 'checked' : ''} onchange="toggleConfigTaskItem(${idx}, this.checked)"></label>
                        <div class="cfg-seq-content">
                            <div class="cfg-seq-head">
                                <span class="cfg-seq-title">${escapeHtml(t.label || t.name || t.id)}</span>
                                ${t.name && t.label && t.name !== t.label ? `<code class="cfg-seq-id-chip">${escapeHtml(t.name)}</code>` : ""}
                                ${diffBadges}
                            </div>
                            ${t.meta ? `<div class="cfg-seq-meta" title="${escapeHtml(t.meta)}">${escapeHtml(t.meta)}</div>` : ""}
                        </div>
                    </div>`;
                }).join("")}
            </div>`;
        const footerHtml = isStepMode ? `
            <div class="cfg-modal-footer">
                <button type="button" class="btn" onclick="clearStepTaskOverrideFromModal()">清除覆写 (${stepToolHasPreset ? '跟随卡片预设' : '跟随工具'})</button>
                <div class="cfg-btn-group"><button type="button" class="btn" onclick="closeModal('toolConfigModal')">取消</button><button type="button" class="btn btn-primary" onclick="saveToolConfigSequenceModal()" ${!seq.found ? 'disabled' : ''}>${ICONS.save}<span>应用到本步骤</span></button></div>
            </div>` : `
            <div class="cfg-modal-footer">
                <div class="cfg-btn-group">${hasCardPreset ? `<button type="button" class="btn" onclick="clearToolCardPresetOverride('${escapeHtml(tool.id)}', true)">清除本卡预设</button>` : ""}<span class="cfg-muted-inline">仅保存于 GAB 当前卡片，运行前临时覆写、结束后还原</span></div>
                <div class="cfg-btn-group"><button type="button" class="btn" onclick="closeModal('toolConfigModal')">关闭</button><button type="button" class="btn btn-primary" onclick="saveToolConfigSequenceModal()" ${!seq.found ? 'disabled' : ''}>${ICONS.save}<span>保存为本卡预设</span></button></div>
            </div>`;
        mainSectionHtml = `${instancesHtml}${seqBodyHtml}${footerHtml}`;
    }

    bodyEl.innerHTML = `
        <div class="cfg-meta-header"><span class="tag tag-primary">${escapeHtml(getAdapterDisplayName(tool.adapter_id || "generic"))}</span><span class="cfg-muted-inline">根目录: <code>${escapeHtml(tool.root_dir || "未绑定")}</code></span></div>
        ${processWarnHtml}
        <div class="cfg-mode-banner ${isStepMode ? 'is-step' : 'is-tool'}"><span class="cfg-banner-dot"></span><div class="cfg-banner-text">${bannerText}</div></div>
        ${tabsNavHtml}<div id="cfgModalTabPane" class="cfg-tab-pane">${mainSectionHtml}</div>
    `;
}

