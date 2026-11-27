// 脚本 CLI 参数白盒对照表、--help 实时探测与适配器绑定弹窗
import { appState, uiState } from '../core/state.js';
import { apiCall, refreshState } from '../core/api.js';
import { escapeHtml, escapeRegex, showToast, openModal, closeModal, getAdapterDisplayName, resolveToolExecutionMode, buildCliCacheKey, getExecutionModeMeta } from '../core/utils.js';
import { getGabSelectVal, renderGabSelectHtml } from '../ui/select.js';
import { ICONS } from '../ui/icons.js';
import { renderAdapterContractHtml } from '../ui/adapter_contract.js';
import { buildToolPayloadFromCard } from './tool_actions.js';
import { openAdapterCenterModal } from './adapter_center.js';

export function isFlagPresentInArgs(argsStr, flagsInput) {
    if (!argsStr || !flagsInput) return false;
    const flags = (typeof flagsInput === "string")
        ? flagsInput.split(",").map(f => f.trim()).filter(Boolean)
        : [flagsInput];
    return flags.some(f => {
        const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "i");
        return pattern.test(argsStr);
    });
}

export function toggleArgFlag(toolId, flagsStr, defaultFlag, isChecked) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    let cur = input.value.trim();
    const flags = (flagsStr || "").split(",").map(f => f.trim()).filter(Boolean);

    if (isChecked) {
        if (!isFlagPresentInArgs(cur, flagsStr)) {
            const flagToAdd = defaultFlag || flags[0] || "";
            if (flagToAdd) {
                input.value = cur ? `${cur} ${flagToAdd}` : flagToAdd;
            }
        }
    } else {
        flags.forEach(f => {
            const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "gi");
            cur = cur.replace(pattern, " ").trim().replace(/\s{2,}/g, " ");
        });
        input.value = cur;
    }
}

export function syncCheckboxesFromInput(toolId) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    const val = input.value;
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (!container) return;
    const checkboxes = container.querySelectorAll("input[type='checkbox'][data-flags]");
    checkboxes.forEach(cb => {
        const flagsStr = cb.getAttribute("data-flags");
        cb.checked = isFlagPresentInArgs(val, flagsStr);
    });
}


export const cliInspectionCache = new Map();

export function getCliInspectionFromStorage(cacheKey) {
    if (cliInspectionCache.has(cacheKey)) {
        return cliInspectionCache.get(cacheKey);
    }
    try {
        const raw = localStorage.getItem(`gab_cli_cache_${cacheKey}`);
        if (raw) {
            const parsed = JSON.parse(raw);
            cliInspectionCache.set(cacheKey, parsed);
            return parsed;
        }
    } catch (e) {}
    return null;
}

export function saveCliInspectionToStorage(cacheKey, data) {
    cliInspectionCache.set(cacheKey, data);
    try {
        localStorage.setItem(`gab_cli_cache_${cacheKey}`, JSON.stringify(data));
    } catch (e) {}
}

export async function initCliChecklistForTool(tool, forceRefresh = false, allowProbe = false) {
    const execMode = resolveToolExecutionMode(tool);
    if (execMode === "gui_observe") return null;

    const container = document.getElementById(`tool_cli_checklist_${tool.id}`);
    const presetsEl = document.getElementById(`tool_cli_presets_${tool.id}`);
    if (!container) return null;

    const cacheKey = buildCliCacheKey(tool);

    try {
        let res = null;
        if (!forceRefresh) {
            res = getCliInspectionFromStorage(cacheKey);
        }

        if (!res) {
            if (!allowProbe && !forceRefresh) {
                // 不触发任何命令行真实进程调用，仅拉取适配器规范中预声明的静态参数
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: false,
                    execution_mode_override: tool.execution_mode_override || ""
                });
                const options = res.options || [];
                if (options.length === 0) {
                    if (presetsEl) presetsEl.innerHTML = "";
                    if (res.execution_mode === "config_driven" || execMode === "config_driven") {
                        container.innerHTML = `<div class="text-sub-115-py">当前为配置驱动模式，通常无需额外命令行参数。</div>`;
                    } else if (res.supports_help_probe === false || res.probe_status === "skipped_gui_binary" || res.probe_status === "disabled_by_adapter") {
                        container.innerHTML = `<div class="text-sub-115-py">${escapeHtml(res.probe_message || "当前工具已禁用后台 --help 探测，如需参数可手动填写。")}</div>`;
                    } else {
                        container.innerHTML = `
                            <div class="flex-between text-sub-115 py-15">
                                <span>未缓存参数对照表，可点击右侧「探测」</span>
                                <button type="button" class="btn btn-sm btn-xs-compact" onclick="refreshCliOptionsForTool('${tool.id}')">探测参数</button>
                            </div>
                        `;
                    }
                    return res;
                }
            } else {
                // 用户显式点击了「刷新」或「保存并探测」
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: true,
                    execution_mode_override: tool.execution_mode_override || ""
                });
                saveCliInspectionToStorage(cacheKey, res);
            }
        }

        if (presetsEl) {
            const presets = res.presets || [];
            presetsEl.innerHTML = presets.map(p => `
                <button type="button" class="btn btn-sm btn-chip-card" title="${escapeHtml(p.desc || '')}" data-input-id="tool_cli_args_${escapeHtml(tool.id)}" data-args="${escapeHtml(p.args || '')}" data-name="${escapeHtml(p.name || '')}" data-sync-tool="${escapeHtml(tool.id)}" onclick="applyPresetFromEl(this)">
                    <span class="text-accent-bold">+</span> <span>${escapeHtml(p.name)}</span>
                </button>
            `).join("");
        }
        const options = res.options || [];
        if (options.length === 0) {
            if (res.raw_help) {
                container.innerHTML = `<pre class="modal-help-pre">${escapeHtml(res.raw_help)}</pre>`;
            } else if (res.probe_message) {
                container.innerHTML = `<div class="text-sub-115-py">${escapeHtml(res.probe_message)}</div>`;
            } else if (res.execution_mode === "config_driven" || execMode === "config_driven") {
                container.innerHTML = `<div class="text-sub-115-py">当前为配置驱动模式，无需强制填写 CLI 参数。</div>`;
            } else {
                container.innerHTML = `<div class="text-sub-115-py">该程序无需额外命令行参数或为纯图形客户端。</div>`;
            }
            return res;
        }

        const currentArgs = (document.getElementById(`tool_cli_args_${tool.id}`)?.value || tool.cli_args || "");
        container.innerHTML = options.map(opt => {
            const aliasList = [opt.flag, opt.short, opt.long].filter(Boolean);
            const flagsStr = aliasList.join(",");
            const defaultFlag = opt.long || opt.flag || opt.short || "";
            const isChecked = isFlagPresentInArgs(currentArgs, flagsStr);
            const subTag = opt.kind === "subcommand" ? `<span class="tag tag-primary tag-xs-ml">子命令</span>` : "";
            const recTag = opt.recommended ? `<span class="tag tag-active tag-xs-ml">推荐</span>` : "";
            return `
            <label class="cli-option-check-item">
                <input type="checkbox" data-flags="${escapeHtml(flagsStr)}" data-default="${escapeHtml(defaultFlag)}" ${isChecked ? 'checked' : ''} onchange="toggleArgFlag('${tool.id}', '${escapeHtml(flagsStr)}', '${escapeHtml(defaultFlag)}', this.checked)">
                <span class="cli-option-code">${escapeHtml(opt.display || defaultFlag)}${subTag}${recTag}</span>
                <span class="cli-option-desc">${escapeHtml(opt.desc || "")}</span>
            </label>`;
        }).join("");
        return res;
    } catch (e) {
        container.innerHTML = `<div class="text-sub-115-py">获取参数对照表异常: ${escapeHtml(e.message)}</div>`;
        return null;
    }
}

export async function refreshCliOptionsForTool(toolId, overrideAdapterId = null) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const cliPath = document.getElementById(`tool_cli_path_${toolId}`)?.value || (tool && tool.cli_exec_path) || "";
    const adapterId = overrideAdapterId || (tool && tool.adapter_id) || "generic";
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value || (tool && tool.root_dir) || "";
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (container) {
        container.innerHTML = `<div class="text-sub-xs-p">正在探测可用参数 (可能短暂拉起探测进程)...</div>`;
    }
    const res = await initCliChecklistForTool({
        id: toolId,
        cli_exec_path: cliPath,
        gui_exec_path: tool?.gui_exec_path || "",
        adapter_id: adapterId,
        root_dir: rootDir,
        cli_args: document.getElementById(`tool_cli_args_${toolId}`)?.value || "",
        execution_mode_override: tool?.execution_mode_override || ""
    }, true, true);
    if (res && (res.probe_status === "skipped_gui_binary" || res.probe_status === "skipped_gui_mode" || res.probe_status === "disabled_by_adapter")) {
        showToast(res.probe_message || "已安全跳过 --help 探测", "#f59e0b");
    } else {
        showToast(res?.probe_message || "参数对照表探测完成并已缓存", "#10b981");
    }
}

export function applyPresetToInput(inputId, argsVal, presetName) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = argsVal;
    showToast(`已应用参数预设: ${presetName}`, "#10b981");
}

export function applyPresetFromEl(el) {
    if (!el) return;
    applyPresetToInput(el.dataset.inputId || "", el.dataset.args || "", el.dataset.name || "");
    if (el.dataset.syncTool) {
        syncCheckboxesFromInput(el.dataset.syncTool);
    }
}

export function renderCliOptionsForContainer(presetsElId, optionsElId, inputElId, res) {
    const presetsEl = document.getElementById(presetsElId);
    const optionsEl = document.getElementById(optionsElId);
    const presets = res?.presets || [];
    const options = res?.options || [];
    const execMode = res?.execution_mode || "cli";

    if (presetsEl) {
        presetsEl.innerHTML = presets.map(p => `
            <button type="button" class="btn btn-sm add-step-preset-btn" title="${escapeHtml(p.desc || '')}" data-input-id="${escapeHtml(inputElId)}" data-args="${escapeHtml(p.args || '')}" data-name="${escapeHtml(p.name || '')}" onclick="applyPresetFromEl(this)">
                <span>+ ${escapeHtml(p.name || '')}</span>
            </button>
        `).join("");
    }

    if (optionsEl) {
        if (options.length === 0) {
            if (execMode === "gui_observe") {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">纯 GUI 观测模式，通常无需命令行参数，直接以默认空参启动即可。</div>`;
            } else if (execMode === "config_driven") {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">配置驱动模式，通常无需命令行参数（由工具配置文件控制）。</div>`;
            } else {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">${escapeHtml(res?.probe_message || "暂无预声明 CLI 参数对照项，可直接手动输入。")}</div>`;
            }
            return;
        }
        optionsEl.innerHTML = options.map(opt => {
            const flag = opt.long || opt.flag || opt.short || "";
            const subTag = opt.kind === "subcommand" ? `<span class="tag tag-primary tag-xs-ml">子命令</span>` : "";
            return `
            <div class="add-step-opt-item" data-input-id="${escapeHtml(inputElId)}" data-args="${escapeHtml(flag)}" data-name="${escapeHtml(opt.display || flag)}" onclick="applyPresetFromEl(this)">
                <span class="add-step-opt-code">${escapeHtml(opt.display || flag)}${subTag}</span>
                <span class="add-step-opt-desc">${escapeHtml(opt.desc || "")}</span>
            </div>`;
        }).join("");
    }
}


export function renderModalAdapterContractHtml(ad) {
    return renderAdapterContractHtml(ad, { showHeader: true, compact: true });
}

export async function previewSelectedAdapterInModal(adapterId) {
    const box = document.getElementById("modalAdapterContractBox");
    if (!box) return;
    if (adapterId === "__auto__") {
        box.innerHTML = `
        <div class="card adapter-modal-auto-card">
            <div class="adapter-contract-header-top">
                <div class="adapter-contract-title">自动识别匹配适配器</div>
                <span class="tag tag-primary">AUTO MATCH</span>
            </div>
            <div class="adapter-contract-desc">
                点击「保存并探测」后，系统将根据上方探测根目录中的特征文件自动匹配评分最高的已注册适配器（未命中专属特征时自动回退至通用标准适配器），并立即探测回填 CLI/GUI 入口、默认参数、Web 地址与版本号。
            </div>
        </div>`;
        return;
    }
    box.innerHTML = `<div class="adapter-modal-loading">正在加载适配器详情...</div>`;
    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId || "generic")}`);
        box.innerHTML = renderModalAdapterContractHtml(res.adapter || {});
    } catch (e) {
        box.innerHTML = `<div class="adapter-modal-error">读取适配器详情失败: ${escapeHtml(e.message)}</div>`;
    }
}

export async function applyAdapterSelectionFromModal(toolId) {
    const payload = buildToolPayloadFromCard(toolId);
    if (!payload) return;

    const chosenVal = getGabSelectVal("modalToolAdapterSelect") || "generic";
    const modeOverride = getGabSelectVal("modalToolExecModeOverride") || "";
    const rootDirInput = document.getElementById("modalAdapterRootDir");
    const rootDir = (rootDirInput ? rootDirInput.value : payload.root_dir || "").trim();
    payload.execution_mode_override = modeOverride;

    if (!rootDir) {
        if (chosenVal === "__auto__") {
            showToast("自动识别需要先填写或选择探测根目录", "#ef4444");
            rootDirInput?.focus();
            return;
        }
        payload.adapter_id = chosenVal;
        try {
            await apiCall("/api/tools", "POST", payload);
            closeModal("adapterModal");
            const modeSuffix = modeOverride ? `，单卡模式已覆盖为 ${getExecutionModeMeta(modeOverride).shortLabel}` : "（未设置根目录，暂未探测路径）";
            showToast(`已切换为 [${getAdapterDisplayName(chosenVal)}]${modeSuffix}`, "#10b981");
            await refreshState();
        } catch (e) {
            showToast("保存适配器失败: " + e.message, "#ef4444");
        }
        return;
    }

    showToast("正在应用适配器并探测目录...", "#3b82f6");
    try {
        const info = await apiCall("/api/tools/inspect", "POST", {
            path: rootDir,
            adapter_id: chosenVal === "__auto__" ? null : chosenVal
        });
        if (!info.valid) {
            showToast(info.error || "目录探测失败，请检查根目录路径", "#ef4444");
            return;
        }

        const prevAdapterId = payload.adapter_id || "generic";
        payload.root_dir = info.root_dir || rootDir;
        payload.adapter_id = info.adapter_id || (chosenVal === "__auto__" ? "generic" : chosenVal);

        if (info.name) {
            const curName = (payload.name || "").trim();
            const isDefaultName = !curName || curName === "新建脚本" || curName === "新脚本工具" || curName === "新建自定义工具" || curName.endsWith("新脚本");
            if (isDefaultName) {
                payload.name = info.name;
            }
        }
        if (info.cli_exec_path) payload.cli_exec_path = info.cli_exec_path;
        if (info.cli_args !== undefined) payload.cli_args = info.cli_args;
        if (info.gui_exec_path) payload.gui_exec_path = info.gui_exec_path;
        if (info.gui_args !== undefined) payload.gui_args = info.gui_args;
        if (info.external_log_path !== undefined) payload.external_log_path = info.external_log_path;
        if (info.web_ui_url) {
            payload.web_ui_url = info.web_ui_url;
        } else if (prevAdapterId !== payload.adapter_id && payload.adapter_id !== "generic") {
            payload.web_ui_url = "";
        }
        if (info.require_admin !== undefined) payload.require_admin = Boolean(info.require_admin);
        if (info.default_watchdog && prevAdapterId !== payload.adapter_id) {
            payload.watchdog = { ...(payload.watchdog || {}), ...info.default_watchdog };
        }

        if (!payload.update) payload.update = {};
        if (info.github_repo) payload.update.github_repo = info.github_repo;
        if (info.update_method) payload.update.method = info.update_method;
        if (info.current_version && info.current_version !== "未知") {
            payload.update.current_version = info.current_version;
        }

        if (info.cli_options || info.cli_presets || info.cli_probe_message) {
            const newKey = buildCliCacheKey({
                id: toolId,
                cli_exec_path: payload.cli_exec_path || "",
                adapter_id: payload.adapter_id || "",
                root_dir: payload.root_dir || "",
                execution_mode_override: payload.execution_mode_override || ""
            });
            const effMode = modeOverride || info.execution_mode || "cli";
            if (typeof saveCliInspectionToStorage === "function") {
                saveCliInspectionToStorage(newKey, {
                    success: true,
                    execution_mode: effMode,
                    probe_status: modeOverride === "gui_observe" ? "skipped_gui_mode" : (info.cli_probe_status || "not_run"),
                    probe_message: modeOverride === "gui_observe" ? "当前卡片已切换为纯 GUI 观测覆盖模式" : (info.cli_probe_message || ""),
                    presets: info.cli_presets || [],
                    options: info.cli_options || [],
                    subcommands: info.cli_subcommands || [],
                    raw_help: ""
                });
            }
        }

        await apiCall("/api/tools", "POST", payload);
        closeModal("adapterModal");
        showToast(`已切换为 [${getAdapterDisplayName(payload.adapter_id)}] 并完成探测保存`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存并探测失败: " + e.message, "#ef4444");
    }
}

export async function openAdapterSettings(toolId) {
    uiState.currentAdapterToolId = toolId;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const modal = document.getElementById("adapterModal");
    const body = document.getElementById("adapterModalBody");
    const titleEl = document.getElementById("adapterModalTitle");
    if (!modal || !body) {
        showToast("未找到适配器弹窗组件，请刷新页面", "#ef4444");
        return;
    }
    if (titleEl) {
        titleEl.textContent = `[${tool ? tool.name : toolId}] 适配器`;
    }

    const toolAdapterId = tool?.adapter_id || "generic";
    const cardRootDir = (document.getElementById(`tool_root_dir_${toolId}`)?.value || tool?.root_dir || "").trim();
    const adapterList = (appState.adapters && appState.adapters.length > 0)
        ? appState.adapters
        : [{ adapter_id: "generic", name: "通用标准脚本适配器" }];

    const adapterOptions = [
        { value: "__auto__", label: "自动识别 (按目录特征匹配)" },
        ...adapterList.map(a => ({
            value: a.adapter_id,
            label: a.name || a.adapter_id
        }))
    ];
    if (!adapterOptions.some(o => o.value === toolAdapterId)) {
        adapterOptions.push({ value: toolAdapterId, label: toolAdapterId });
    }
    const currentOverride = String(tool?.execution_mode_override || "").trim().toLowerCase();
    const execModeOverrideOptions = [
        { value: "", label: "跟随适配器契约默认 (推荐)" },
        { value: "cli", label: "CLI 模式 · 命令行参数驱动" },
        { value: "config_driven", label: "配置驱动 · 无参直起" },
        { value: "gui_observe", label: "纯 GUI 观测 · 图形窗口与日志监控" }
    ];

    body.innerHTML = `
    <div class="card surface-step-panel">
        <div class="flex-between flex-wrap gap-3">
            <div class="step-index-label">绑定适配器</div>
            <div class="flex-1-min-220">
                ${renderGabSelectHtml("modalToolAdapterSelect", adapterOptions, toolAdapterId, (val) => previewSelectedAdapterInModal(val), "u-w-full compact")}
            </div>
        </div>
        <div class="flex-between flex-wrap gap-3">
            <div class="step-index-label">探测根目录</div>
            <div class="input-group flex-1-min-220">
                <input id="modalAdapterRootDir" class="input ctrl-sm" value="${escapeHtml(cardRootDir)}" placeholder="如 D:\\Tools\\MyScript（保存选择后将立即触发探测）">
                <button class="btn-icon ctrl-sm-square" onclick="pickFolderForField('modalAdapterRootDir')" title="浏览目录">${ICONS.folder}</button>
            </div>
        </div>
        <div class="flex-between flex-wrap gap-3">
            <div class="step-index-label">单卡执行模式</div>
            <div class="flex-1-min-220">
                ${renderGabSelectHtml("modalToolExecModeOverride", execModeOverrideOptions, currentOverride, null, "u-w-full compact")}
            </div>
        </div>
    </div>

    <div class="u-mb-4" id="modalAdapterContractBox">
        <div class="modal-empty-center">正在读取适配器信息...</div>
    </div>

    <div class="flex-between flex-wrap gap-2">
        <button class="btn" onclick="const sel = getGabSelectVal('modalToolAdapterSelect'); const targetId = (!sel || sel === '__auto__') ? '${escapeHtml(toolAdapterId)}' : sel; closeModal('adapterModal'); openAdapterCenterModal(targetId);">前往适配器中心编辑</button>
        <div class="flex gap-2">
            <button class="btn" onclick="closeModal('adapterModal')">取消</button>
            <button class="btn btn-primary" onclick="applyAdapterSelectionFromModal('${escapeHtml(toolId)}')">${ICONS.save}<span>保存并探测</span></button>
        </div>
    </div>`;

    modal.classList.add("open");
    await previewSelectedAdapterInModal(toolAdapterId);
}

