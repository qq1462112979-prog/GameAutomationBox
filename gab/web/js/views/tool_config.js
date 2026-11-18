// GameAutomationBox (GAB) - 第三方工具内部任务序列探测、编辑与步骤临时覆写弹窗
import { appState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, closeModal, showConfirmDialog, getAdapterDisplayName } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";

const cfgModalState = {
    mode: "tool", // "tool" | "step"
    toolId: "",
    stepIdx: -1,
    instanceId: "",
    sequenceKey: "",
    probeData: null,
    tasks: [],
    setActive: false,
    snapshots: [],
    activeTab: "sequence", // "sequence" | "files"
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
    const hasCardPreset = Boolean(tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    cfgModalState.mode = "tool";
    cfgModalState.toolId = toolId;
    cfgModalState.stepIdx = -1;
    cfgModalState.instanceId = hasCardPreset ? (tool.config_instance_id || "") : "";
    cfgModalState.sequenceKey = hasCardPreset ? (tool.config_sequence_key || "") : "";
    cfgModalState.setActive = false;
    cfgModalState.activeTab = "sequence";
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
    const hasCardPreset = Boolean(tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const initialSource = hasStepOv ? step : (hasCardPreset ? tool : null);

    cfgModalState.mode = "step";
    cfgModalState.toolId = tool.id;
    cfgModalState.stepIdx = stepIdx;
    cfgModalState.instanceId = initialSource ? (initialSource.config_instance_id || "") : "";
    cfgModalState.sequenceKey = initialSource ? (initialSource.config_sequence_key || "") : "";
    cfgModalState.setActive = Boolean(cfgModalState.instanceId);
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
            : `[${tool.name}] 运行序列预设与工具配置`;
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
        if (overlaySource) {
            cfgModalState.tasks = _overlayTasksFromSource(rawTasks, overlaySource);
        } else {
            cfgModalState.tasks = rawTasks.map(t => ({ ...t }));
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
    cfgModalState.activeTab = tabName === "files" ? "files" : "sequence";
    renderToolConfigModalBody();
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

    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tool.id)}/preset-sequence`, "POST", {
            config_override_enabled: true,
            instance_id: cfgModalState.instanceId || "",
            sequence_key: cfgModalState.sequenceKey || "",
            tasks: serializedTasks
        });
        if (res.success) {
            await refreshState();
            closeModal("toolConfigModal");
            showToast(`已保存 [${tool.name}] 卡片序列预设（不动源文件，运行前快照、结束后自动还原）`, "#10b981");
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

export async function writeToolConfigToDiskSource() {
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!tool) return;
    const seqPath = cfgModalState.probeData?.task_sequence?.source_path || tool.root_dir || "工具本地配置文件";
    const ok = await showConfirmDialog({
        title: "直接写回工具本地源文件",
        message: `确认将当前任务顺序与勾选直接覆盖写入 [${seqPath}] 吗？写前会自动备份一份快照；该操作会直接修改工具磁盘默认配置，影响同工具直启或其他未启用预设的流程。`,
        confirmText: "确认写回源文件",
        isDanger: false
    });
    if (!ok) return;

    const setActiveChk = document.getElementById("cfgSetActiveInstanceChk");
    const setActive = Boolean(setActiveChk && setActiveChk.checked);
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(tool.id)}/task-sequence`, "POST", {
            instance_id: cfgModalState.instanceId || "",
            sequence_key: cfgModalState.sequenceKey || "",
            tasks: cfgModalState.tasks.map(t => ({ id: t.id, enabled: Boolean(t.enabled) })),
            set_active: setActive,
            create_backup: true
        });
        if (res.success) {
            showToast(
                res.backup_snapshot_id
                    ? `已写回工具本地源文件（已自动留存快照 ${res.backup_snapshot_id}）`
                    : "已成功写回工具本地源文件",
                "#10b981"
            );
            await _loadToolConfigModalData(_getActiveOverlaySource(cfgModalState.instanceId));
        } else {
            showToast(res.error || "写回失败", "#ef4444");
        }
    } catch (e) {
        showToast("写回工具本地源文件失败: " + e.message, "#ef4444");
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

export async function openConfigFileSlotEditor(slotKey) {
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

export function closeConfigFileSlotEditor() {
    cfgModalState.editingFileKey = "";
    cfgModalState.editingFileRaw = "";
    renderToolConfigModalBody();
}

export async function saveConfigFileSlotFromEditor() {
    const toolId = cfgModalState.toolId;
    const slotKey = cfgModalState.editingFileKey;
    const ta = document.getElementById("cfgFileRawTextarea");
    if (!toolId || !slotKey || !ta) return;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(toolId)}/config-file`, "POST", {
            key: slotKey,
            raw_text: ta.value,
            create_backup: true
        });
        if (res.success) {
            cfgModalState.editingFileRaw = res.raw_text || ta.value;
            showToast(`配置文件已校验并写回 (${res.path})`, "#10b981");
            await _loadToolConfigModalData();
        } else {
            showToast(res.error || "校验失败", "#ef4444");
        }
    } catch (e) {
        showToast("写回配置文件失败: " + e.message, "#ef4444");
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
        if (res.success) {
            showToast(`已从快照还原: ${(res.restored_files || []).join(", ")}`, "#10b981");
            await _loadToolConfigModalData();
        } else {
            showToast(res.error || "还原失败", "#ef4444");
        }
    } catch (e) {
        showToast("还原快照失败: " + e.message, "#ef4444");
    }
}

export function renderToolConfigModalBody() {
    const bodyEl = document.getElementById("toolConfigModalBody");
    const tool = (appState.config.tools || []).find(t => t.id === cfgModalState.toolId);
    if (!bodyEl || !tool) return;

    const data = cfgModalState.probeData || {};
    const seq = data.task_sequence || {};
    const instances = seq.instances || [];
    const tasks = cfgModalState.tasks || [];
    const configFiles = data.config_files || [];
    const snapshots = cfgModalState.snapshots || [];
    const isStepMode = cfgModalState.mode === "step";

    const enabledCount = tasks.filter(t => t.enabled).length;
    const adapterLabel = getAdapterDisplayName(tool.adapter_id || "generic");
    const hasCardPreset = Boolean(tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const stepToolHasPreset = isStepMode && hasCardPreset;

    const modeBannerHtml = isStepMode ? `
        <div class="cfg-mode-banner is-step">
            <span class="cfg-banner-dot"></span>
            <div class="cfg-banner-text">
                <strong>步骤临时覆写模式（无损沙盒）：</strong>运行前自动为原配置文件创建快照备份并写入以下序列，任务结束、异常或中止后<strong>自动还原</strong>本地默认配置。${stepToolHasPreset ? "（当前已加载所属卡片的序列预设作为起点）" : ""}
            </div>
        </div>
    ` : `
        <div class="cfg-mode-banner is-tool">
            <span class="cfg-banner-dot"></span>
            <div class="cfg-banner-text">
                ${hasCardPreset
                    ? `<strong>卡片运行预设模式（已启用 · 无损沙盒）：</strong>当前卡片托管着独立任务序列预设，不动 <code>${escapeHtml(seq.source_path || tool.root_dir || "工具源文件")}</code>；运行本卡前自动拍照快照并临时覆写，结束后<strong>自动还原</strong>。`
                    : `<strong>卡片运行预设模式（无损沙盒）：</strong>点右下角「保存为本卡预设」将仅保存在当前卡片内（不改磁盘源文件，与其他流程卡互不冲突）；如需永久修改磁盘默认文件，可点「写入工具源文件」。`}
            </div>
        </div>
    `;

    const tabsNavHtml = !isStepMode ? `
        <div class="cfg-subtabs-bar">
            <button type="button" class="cfg-subtab-btn ${cfgModalState.activeTab === 'sequence' ? 'active' : ''}" onclick="switchToolConfigModalTab('sequence')">
                <span>任务序列 (${tasks.length})</span>
            </button>
            <button type="button" class="cfg-subtab-btn ${cfgModalState.activeTab === 'files' ? 'active' : ''}" onclick="switchToolConfigModalTab('files')">
                <span>配置文件槽位 (${configFiles.length}) &amp; 快照 (${snapshots.length})</span>
            </button>
        </div>
    ` : "";

    let mainSectionHtml = "";

    if (cfgModalState.activeTab === "files" && !isStepMode) {
        const filesHtml = configFiles.length === 0
            ? `<div class="cfg-empty-box">当前适配器未声明配置文件槽位。</div>`
            : configFiles.map(cf => `
                <div class="cfg-file-row">
                    <div class="cfg-file-info">
                        <div class="cfg-file-title-row">
                            <span class="tag adapter-tag-sm">${escapeHtml((cf.format || "json").toUpperCase())}</span>
                            <strong>${escapeHtml(cf.label || cf.key)}</strong>
                            <span class="tag ${cf.valid ? 'tag-active' : (cf.exists ? 'tag-danger' : '')} adapter-tag-sm">
                                ${cf.valid ? '有效' : (cf.exists ? '解析失败' : '未找到')}
                            </span>
                        </div>
                        <div class="cfg-file-path-row">
                            <code>${escapeHtml(cf.path || "")}</code>
                            ${cf.exists ? `<span class="cfg-muted-inline">${Math.max(1, Math.round((cf.size_bytes || 0) / 1024))} KB</span>` : ""}
                            ${cf.error ? `<span class="cfg-err-inline">${escapeHtml(cf.error)}</span>` : ""}
                        </div>
                    </div>
                    ${cf.exists ? `<button type="button" class="btn btn-sm" onclick="openConfigFileSlotEditor('${escapeHtml(cf.key)}')">查看 / 编辑</button>` : ""}
                </div>
            `).join("");

        const editorHtml = cfgModalState.editingFileKey ? `
            <div class="cfg-raw-editor-box">
                <div class="cfg-raw-editor-head">
                    <span>正在编辑: <code>${escapeHtml(cfgModalState.editingFilePath)}</code> (${escapeHtml(cfgModalState.editingFileFmt.toUpperCase())})</span>
                    <div class="cfg-btn-group">
                        <button type="button" class="btn btn-sm" onclick="closeConfigFileSlotEditor()">收起</button>
                        <button type="button" class="btn btn-sm btn-primary" onclick="saveConfigFileSlotFromEditor()">校验并写回</button>
                    </div>
                </div>
                <textarea id="cfgFileRawTextarea" class="input font-mono cfg-raw-textarea">${escapeHtml(cfgModalState.editingFileRaw)}</textarea>
            </div>
        ` : "";

        const snapsHtml = snapshots.length === 0
            ? `<div class="cfg-empty-box">暂无保留的配置备份快照。</div>`
            : snapshots.map(sp => `
                <div class="cfg-file-row">
                    <div class="cfg-file-info">
                        <div class="cfg-file-title-row">
                            <span class="tag adapter-tag-sm">${escapeHtml(sp.kind === "override" ? "临时覆写" : "编辑备份")}</span>
                            <code>${escapeHtml(sp.snapshot_id)}</code>
                            <span class="cfg-muted-inline">${escapeHtml(sp.created_at || "")}</span>
                        </div>
                        <div class="cfg-file-path-row">
                            <span>${escapeHtml(sp.note || "")}</span>
                            <span class="cfg-muted-inline">(${escapeHtml((sp.files || []).join(", "))})</span>
                        </div>
                    </div>
                    <button type="button" class="btn btn-sm" onclick="restoreToolConfigBackupSnapshot('${escapeHtml(sp.snapshot_id)}')">回滚还原</button>
                </div>
            `).join("");

        mainSectionHtml = `
            <div class="cfg-files-section">
                <div class="cfg-section-subtitle">适配器声明配置文件体检</div>
                <div class="cfg-file-list">${filesHtml}</div>
                ${editorHtml}
                <div class="cfg-section-subtitle cfg-section-mt">配置备份快照</div>
                <div class="cfg-file-list">${snapsHtml}</div>
            </div>
        `;
    } else {
        const instancesHtml = instances.length > 0 ? `
            <div class="cfg-instance-bar">
                <span class="cfg-instance-label">账号/配置实例:</span>
                <div class="cfg-instance-tabs">
                    ${instances.map(inst => {
                        const isSel = String(inst.id) === String(cfgModalState.instanceId);
                        return `
                        <button type="button" class="cfg-instance-tab ${isSel ? 'active' : ''}" onclick="switchToolConfigInstance('${escapeHtml(inst.id)}')">
                            ${inst.active ? `<span class="cfg-active-dot" title="当前工具默认激活实例"></span>` : ""}
                            <span>${escapeHtml(inst.label || inst.id)}</span>
                        </button>`;
                    }).join("")}
                </div>
                ${seq.cli_instance_hint ? `<code class="cfg-cli-hint" title="对应的命令行实例参数">${escapeHtml(seq.cli_instance_hint)}</code>` : ""}
            </div>
        ` : "";

        const seqBodyHtml = !seq.found ? `
            <div class="cfg-empty-box">
                <div>${escapeHtml(seq.error || "未能探测到任务序列配置文件，请确认工具根目录已正确绑定且该工具至少初始化运行过一次。")}</div>
            </div>
        ` : `
            <div class="cfg-seq-toolbar">
                <div class="cfg-btn-group">
                    <span id="cfgSeqStatsBadge" class="tag tag-active">已启用 ${enabledCount}/${tasks.length}</span>
                    ${seq.source_path ? `<code class="cfg-source-chip">${escapeHtml(seq.source_path)}</code>` : ""}
                </div>
                <div class="cfg-btn-group">
                    <button type="button" class="btn btn-sm" onclick="toggleAllConfigTasks(true)">全选</button>
                    <button type="button" class="btn btn-sm" onclick="toggleAllConfigTasks(false)">全不选</button>
                    <button type="button" class="btn btn-sm" onclick="switchToolConfigInstance('${escapeHtml(cfgModalState.instanceId)}')">${ICONS.refresh}<span>重新探测</span></button>
                </div>
            </div>
            <div class="cfg-seq-list">
                ${tasks.length === 0 ? `<div class="cfg-empty-box">该实例当前没有配置任务条目。</div>` : tasks.map((t, idx) => {
                    const showRawId = t.name && t.label && t.name !== t.label;
                    return `
                    <div class="cfg-seq-item ${t.enabled ? 'is-enabled' : 'is-disabled'}">
                        <div class="cfg-seq-order-controls">
                            <button type="button" class="btn-icon cfg-move-btn" onclick="moveConfigTaskItem(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="上移">${ICONS.up}</button>
                            <span class="cfg-seq-idx">${String(idx + 1).padStart(2, "0")}</span>
                            <button type="button" class="btn-icon cfg-move-btn" onclick="moveConfigTaskItem(${idx}, 1)" ${idx === tasks.length - 1 ? 'disabled' : ''} title="下移">${ICONS.down}</button>
                        </div>
                        <label class="cfg-seq-switch-wrap">
                            <input type="checkbox" class="gab-switch" ${t.enabled ? 'checked' : ''} onchange="toggleConfigTaskItem(${idx}, this.checked)">
                        </label>
                        <div class="cfg-seq-content">
                            <div class="cfg-seq-head">
                                <span class="cfg-seq-title">${escapeHtml(t.label || t.name || t.id)}</span>
                                ${showRawId ? `<code class="cfg-seq-id-chip">${escapeHtml(t.name)}</code>` : ""}
                            </div>
                            ${t.meta ? `<div class="cfg-seq-meta">${escapeHtml(t.meta)}</div>` : ""}
                        </div>
                    </div>`;
                }).join("")}
            </div>
        `;

        const footerActionsHtml = isStepMode ? `
            <div class="cfg-modal-footer">
                <button type="button" class="btn" onclick="clearStepTaskOverrideFromModal()">清除覆写 (${stepToolHasPreset ? '跟随卡片预设' : '跟随工具'})</button>
                <div class="cfg-btn-group">
                    <button type="button" class="btn" onclick="closeModal('toolConfigModal')">取消</button>
                    <button type="button" class="btn btn-primary" onclick="saveToolConfigSequenceModal()" ${!seq.found ? 'disabled' : ''}>${ICONS.save}<span>应用到本步骤</span></button>
                </div>
            </div>
        ` : `
            <div class="cfg-modal-footer cfg-modal-footer-col">
                <div class="cfg-footer-disk-row">
                    <label class="cfg-active-inst-check">
                        <input type="checkbox" id="cfgSetActiveInstanceChk" ${cfgModalState.setActive ? 'checked' : ''}>
                        <span>写回源文件时同时将当前选中实例设为默认激活实例</span>
                    </label>
                    <div class="cfg-btn-group">
                        ${hasCardPreset ? `<button type="button" class="btn btn-sm" onclick="clearToolCardPresetOverride('${escapeHtml(tool.id)}', true)">清除本卡预设</button>` : ""}
                        <button type="button" class="btn btn-sm" onclick="writeToolConfigToDiskSource()" ${!seq.found || !data.schema_supported ? 'disabled' : ''}>写入工具源文件</button>
                    </div>
                </div>
                <div class="cfg-footer-main-row">
                    <span class="cfg-muted-inline">「保存为本卡预设」仅存于 GAB 当前卡片，运行前临时覆写、结束后自动还原</span>
                    <div class="cfg-btn-group">
                        <button type="button" class="btn" onclick="closeModal('toolConfigModal')">关闭</button>
                        <button type="button" class="btn btn-primary" onclick="saveToolConfigSequenceModal()" ${!seq.found ? 'disabled' : ''}>${ICONS.save}<span>保存为本卡预设</span></button>
                    </div>
                </div>
            </div>
        `;

        mainSectionHtml = `
            ${instancesHtml}
            ${seqBodyHtml}
            ${footerActionsHtml}
        `;
    }

    bodyEl.innerHTML = `
        <div class="cfg-meta-header">
            <span class="tag tag-primary">${escapeHtml(adapterLabel)}</span>
            <span class="cfg-muted-inline">根目录: <code>${escapeHtml(tool.root_dir || "未绑定")}</code></span>
        </div>
        ${modeBannerHtml}
        ${tabsNavHtml}
        ${mainSectionHtml}
    `;
}

