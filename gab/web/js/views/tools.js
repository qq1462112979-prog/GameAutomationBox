import { appState, uiState, isCollapsed, toggleCollapsible, collapseMemory, saveCollapseMemory } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, escapeRegex, showToast, showConfirmDialog, openModal, closeModal, getAdapterDisplayName, getToolAvatarHtml, pickFolderForField, pickFileForField } from "../core/utils.js";
import { mountGabSelect, getGabSelectVal, setGabSelectVal, renderGabSelectHtml, closeAllGabSelects } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderEmptyDashedBox } from "../ui/primitives.js";
import { renderAdapterContractHtml } from "../ui/adapter_contract.js";
import { renderPipeline, renderSchedules, renderHeaderAndBadges, renderLiveCockpit } from "./dashboard.js";
import { switchRightFilter, checkSingleToolUpdate } from "./diagnostics.js";
import { openToolWebUiInGab, stopToolWebServiceFromWebui } from "./webui.js";

export function initStaticGabSelects() {
    mountGabSelect("setUiDensity", [
        { value: "standard", label: "标准模式" },
        { value: "compact", label: "紧凑模式" }
    ], "standard", () => previewUiCustomizations());

    mountGabSelect("setTerminalFontSize", [
        { value: "12", label: "12 px" },
        { value: "13", label: "13 px" },
        { value: "14", label: "14 px" }
    ], "13", () => previewUiCustomizations());

    mountGabSelect("modalGamePlatform", [
        { value: "emulator", label: "安卓模拟器" },
        { value: "pc", label: "PC 客户端" }
    ], "emulator", () => onGamePlatformChange());
}

export let processPollingTimer = null;
export let isProcessPollingBusy = false;

export function startProcessMonitorAutoPolling() {
    if (processPollingTimer) return;
    // 启动 2 秒高频心跳轮询，毫秒级快速识别二游模拟器、客户端及脚本真实运行状态
    processPollingTimer = setInterval(async () => {
        if (document.hidden) return; // 窗口最小化或不可见时避免空转
        if (isProcessPollingBusy) return;
        isProcessPollingBusy = true;
        try {
            await refreshProcessStatus();
        } finally {
            isProcessPollingBusy = false;
        }
    }, 2000);
}

export function initToolsViewMode() {
    const mode = localStorage.getItem("gab_tools_view_mode") || "masonry";
    applyToolsViewMode(mode);
}

export function toggleToolsViewMode() {
    const cur = localStorage.getItem("gab_tools_view_mode") || "masonry";
    const next = cur === "masonry" ? "single" : "masonry";
    localStorage.setItem("gab_tools_view_mode", next);
    applyToolsViewMode(next);
}

export function applyToolsViewMode(mode) {
    const container = document.getElementById("toolsGridContainer");
    const txt = document.getElementById("toolsViewModeText");
    if (!container) return;
    if (mode === "single") {
        container.classList.add("view-single-col");
        if (txt) txt.textContent = "单列整宽";
    } else {
        container.classList.remove("view-single-col");
        if (txt) txt.textContent = "双列紧凑";
    }
}

export function toggleSidebarCollapse() {
    const sb = document.getElementById("leftAppSidebar");
    if (!sb) return;
    const isCollapsed = sb.classList.toggle("is-collapsed");
    localStorage.setItem("gab_sidebar_collapsed", isCollapsed ? "1" : "0");
}


export function toggleAllGameCards(expand) {
    const games = appState.config.games || [];
    games.forEach(g => {
        setCollapsibleState(`game_card_${g.id}`, !expand);
    });
    setCollapsibleState("game_card_uncategorized", !expand);
}

export function toggleAllToolCards(expand) {
    const tools = appState.config.tools || [];
    const currentTools = uiState.currentActiveGameId === "uncategorized"
        ? tools.filter(t => !(appState.config.games || []).some(g => g.id === t.game_id))
        : (uiState.currentActiveGameId ? tools.filter(t => t.game_id === uiState.currentActiveGameId) : tools);
    currentTools.forEach(tool => {
        setCollapsibleState(`tool_card_${tool.id}`, !expand);
    });
}


export function selectGameTab(gameId) {
    uiState.currentActiveGameId = gameId;
    localStorage.setItem("gab_active_game_id", gameId);
    renderToolsGrid();
}

export function getGameFallbackIconHtml(game, isTab = false) {
    const imgClass = isTab ? "game-tab-icon" : "game-active-avatar";
    const size = isTab ? "18px" : "34px";
    const radius = isTab ? "2px" : "6px";

    return `<div class="${imgClass}" style="width:${size}; height:${size}; display:flex; align-items:center; justify-content:center; color:var(--text-secondary); background:rgba(255,255,255,0.04); border:1px solid var(--border-subtle); border-radius:${radius}; flex-shrink:0;">${ICONS.sliders}</div>`;
}

export function onGameExeIconError(imgEl, gameId, isTab) {
    if (!imgEl || !imgEl.parentNode) return;
    const game = (appState.config?.games || []).find(g => g.id === gameId) || null;
    const wrapper = document.createElement("div");
    wrapper.innerHTML = getGameFallbackIconHtml(game, isTab);
    if (wrapper.firstElementChild) {
        imgEl.replaceWith(wrapper.firstElementChild);
    }
}

function buildGameIconUrl(execPath, androidPkg, emuDir, size = 64) {
    const qs = new URLSearchParams({ size: String(size) });
    if (execPath) qs.set("path", execPath);
    if (androidPkg) qs.set("package", androidPkg);
    if (emuDir) qs.set("emu_dir", emuDir);
    return `/api/games/icon?${qs.toString()}`;
}

export function getGameIconHtml(game, isTab = false) {
    const execPath = (game?.game_exec_path || "").trim();
    const androidPkg = (game?.android_package || "").trim();
    const emuDir = (game?.emulator_dir || "").trim();
    if (execPath || androidPkg) {
        const imgClass = isTab ? "game-tab-icon" : "game-active-avatar";
        const size = isTab ? "18px" : "34px";
        const radius = isTab ? "2px" : "6px";
        const iconSize = isTab ? 32 : 64;
        const iconUrl = buildGameIconUrl(execPath, androidPkg, emuDir, iconSize);
        const safeId = escapeHtml(game?.id || "");
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${radius}; flex-shrink:0;" src="${iconUrl}" alt="${escapeHtml(game?.name || '')}" onerror="onGameExeIconError(this, '${safeId}', ${Boolean(isTab)})">`;
    }
    return getGameFallbackIconHtml(game, isTab);
}


export const POLICY_PRESET_ITEMS = [
    {
        key: "standard",
        name: "标准闭环",
        tag: "推荐",
        color: "var(--c-primary)",
        desc: "启动拉游戏，结束后全关"
    },
    {
        key: "pipeline",
        name: "流水线",
        tag: "保模拟器",
        color: "var(--c-active)",
        desc: "启动拉游戏，完成仅关客户端"
    },
    {
        key: "keep_alive",
        name: "保活调试",
        tag: "不自动开关",
        color: "#f59e0b",
        desc: "不自动拉起或关闭游戏"
    },
    {
        key: "custom",
        name: "自定义",
        tag: "自由配置",
        color: "#ec4899",
        desc: "按下方起停条件执行"
    }
];


export function toggleTriggerRulesPanel(gameId) {
    uiState.triggerPanelOpenMap[gameId] = !uiState.triggerPanelOpenMap[gameId];
    renderToolsGrid();
}

export function togglePolicyDropdown(gameId, event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById(`policyDropdown_${gameId}`);
    if (!dropdown) return;
    const wasOpen = dropdown.classList.contains("open");
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (!wasOpen) {
        dropdown.classList.add("open");
    }
}

export async function selectPolicyFromDropdown(gameId, policyKey) {
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (policyKey === "custom") {
        uiState.triggerPanelOpenMap[gameId] = true;
    }
    await switchGamePolicy(gameId, policyKey);
}

document.addEventListener("click", (e) => {
    if (!e.target.closest(".custom-policy-dropdown")) {
        document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    }
});

export function getEffectiveGamePolicyMeta(game) {
    const curPolicy = game?.process_policy || "standard";
    const isCustom = curPolicy === "custom";
    const custom = isCustom ? (game.policy_custom_config || {}) : {};
    const successMap = { close_emulator: "close_all", close_game: "close_game_only" };
    const failMap = { terminate_all: "kill_all" };

    let defPre = true;
    let defSuccess = "close_all";
    let defFail = "kill_all";
    if (curPolicy === "pipeline") {
        defSuccess = "close_game_only";
    } else if (curPolicy === "keep_alive") {
        defPre = false;
        defSuccess = "keep_alive";
        defFail = "keep_alive";
    }

    const rawS = custom.post_on_success || custom.post_action_success;
    const rawF = custom.post_on_failure || custom.post_action_failure;
    return {
        policyKey: curPolicy,
        preStart: custom.pre_start_emulator !== undefined ? Boolean(custom.pre_start_emulator) : defPre,
        preKill: Boolean(custom.pre_kill_stale),
        preWait: custom.pre_wait_sec !== undefined ? custom.pre_wait_sec : 15,
        preCmd: custom.pre_launch_cmd || "",
        postSuccess: successMap[rawS] || rawS || defSuccess,
        postFail: failMap[rawF] || rawF || defFail,
        postDelay: custom.post_delay_sec !== undefined ? custom.post_delay_sec : 3,
        procs: (custom.extra_kill_processes && custom.extra_kill_processes.length > 0)
            ? custom.extra_kill_processes
            : (game?.game_process_names || [])
    };
}

export function renderPolicySelectorHtml(game) {
    const curPolicy = game.process_policy || "standard";
    const activePreset = POLICY_PRESET_ITEMS.find(p => p.key === curPolicy) || POLICY_PRESET_ITEMS[0];
    const isTriggerOpen = Boolean(uiState.triggerPanelOpenMap[game.id]);

    return `
    <div class="policy-control-bar">
        <div class="policy-bar-left">
            <span class="policy-bar-label">游戏环境策略:</span>
            <div class="custom-policy-dropdown" id="policyDropdown_${game.id}">
                <div class="custom-dropdown-trigger" onclick="togglePolicyDropdown('${game.id}', event)" title="选择游戏进程策略">
                    <div class="dropdown-trigger-content">
                        <span class="policy-dot" style="background:${activePreset.color};"></span>
                        <span>${escapeHtml(activePreset.name)}</span>
                        <span class="tag" style="font-size:10px; padding:0 4px; border-color:${activePreset.color}; color:${activePreset.color};">${escapeHtml(activePreset.tag)}</span>
                    </div>
                    <svg class="icon icon-sm dropdown-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </div>
                <div class="custom-dropdown-menu">
                    ${POLICY_PRESET_ITEMS.map(p => `
                    <div class="dropdown-menu-item ${p.key === curPolicy ? 'active' : ''}" onclick="selectPolicyFromDropdown('${game.id}', '${p.key}')">
                        <div class="dropdown-menu-item-top">
                            <div style="display:flex; align-items:center; gap:6px;">
                                <span class="policy-dot" style="background:${p.color};"></span>
                                <span class="dropdown-menu-item-name">${escapeHtml(p.name)}</span>
                            </div>
                            <span class="tag" style="font-size:10px; padding:0 4px; border-color:${p.color}; color:${p.color};">${escapeHtml(p.tag)}</span>
                        </div>
                        <div class="dropdown-menu-item-desc">${escapeHtml(p.desc)}</div>
                    </div>`).join("")}
                </div>
            </div>
            <span style="font-size:12px; color:var(--text-secondary); margin-left:4px;">${escapeHtml(activePreset.desc)}</span>
        </div>
        <div class="policy-bar-right">
            <button class="btn btn-sm ${isTriggerOpen ? 'btn-primary' : ''}" style="height:30px; font-size:12px;" onclick="toggleTriggerRulesPanel('${game.id}')" title="展开或编辑具体起停条件">
                ${ICONS.sliders}
                <span>${isTriggerOpen ? '收起规则' : '起停规则'}</span>
            </button>
        </div>
    </div>
    ${isTriggerOpen ? renderTriggerRulesPanelHtml(game) : ''}`;
}

export function renderTriggerRulesPanelHtml(game) {
    const meta = getEffectiveGamePolicyMeta(game);
    const procsStr = (meta.procs || []).join(", ");

    return `
    <div class="trigger-rules-panel">
        <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:1px solid rgba(255,255,255,0.06); padding-bottom:6px;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); display:flex; align-items:center; gap:6px;">
                ${ICONS.sliders}
                <span>游戏起停规则</span>
            </div>
            <div style="font-size:11px; color:var(--text-secondary);">仅管游戏/模拟器；脚本重试与看门狗在下方脚本卡配置</div>
        </div>

        <div class="trigger-rules-grid">
            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>启动前 (Pre-Run)</span>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_start_${game.id}" ${meta.preStart ? 'checked' : ''}>
                        <span>拉起模拟器与游戏</span>
                    </label>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_kill_${game.id}" ${meta.preKill ? 'checked' : ''}>
                        <span>启动前清理旧残留进程</span>
                    </label>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 110px 1fr; align-items:center; gap:8px;">
                    <label>就绪缓冲(秒):</label>
                    <input type="number" id="input_pre_wait_${game.id}" class="input input-sm" value="${meta.preWait}" min="3" max="180">
                </div>
                <div class="trigger-rule-item">
                    <label>前置命令 (可选):</label>
                    <input id="input_pre_cmd_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(meta.preCmd)}" placeholder="如前置初始化命令">
                </div>
            </div>

            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"></rect></svg>
                    <span>终态清理 (Post-Run)</span>
                </div>

                <div class="trigger-rule-item">
                    <label>最终成功:</label>
                    <div class="tactical-pill-group cols-3" id="group_post_success_${game.id}" data-val="${meta.postSuccess}">
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'close_all' ? 'active' : ''}" data-val="close_all" onclick="selectTacticalPill('group_post_success_${game.id}', 'close_all')">全关</button>
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'close_game_only' ? 'active' : ''}" data-val="close_game_only" onclick="selectTacticalPill('group_post_success_${game.id}', 'close_game_only')">仅关游戏</button>
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_success_${game.id}', 'keep_alive')">保持运行</button>
                    </div>
                </div>

                <div class="trigger-rule-item">
                    <label>最终失败/卡死 (重试耗尽后):</label>
                    <div class="tactical-pill-group" id="group_post_fail_${game.id}" data-val="${meta.postFail}">
                        <button type="button" class="tactical-pill ${meta.postFail === 'kill_all' ? 'active' : ''}" data-val="kill_all" onclick="selectTacticalPill('group_post_fail_${game.id}', 'kill_all')">全杀释放</button>
                        <button type="button" class="tactical-pill ${meta.postFail === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_fail_${game.id}', 'keep_alive')">保持现场</button>
                    </div>
                </div>

                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 110px 1fr; align-items:center; gap:8px;">
                    <label>关前等待(秒):</label>
                    <input type="number" id="input_post_delay_${game.id}" class="input input-sm" value="${meta.postDelay}" min="0" max="60">
                </div>
                <div class="trigger-rule-item">
                    <label>受控进程 (逗号分隔):</label>
                    <input id="input_post_procs_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(procsStr)}" placeholder="如 dnplayer.exe, ZenlessZoneZero.exe">
                </div>
            </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px; padding-top:6px; border-top:1px solid rgba(255,255,255,0.06);">
            <button class="btn btn-sm" onclick="toggleTriggerRulesPanel('${game.id}')">收起</button>
            <button class="btn btn-sm btn-primary" onclick="saveCustomTriggerRules('${game.id}')">
                ${ICONS.save}
                <span>保存游戏规则</span>
            </button>
        </div>
    </div>`;
}

export async function saveCustomTriggerRules(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;

    const preStart = document.getElementById(`chk_pre_start_${gameId}`)?.checked ?? true;
    const preKill = document.getElementById(`chk_pre_kill_${gameId}`)?.checked ?? false;
    const preWait = parseInt(document.getElementById(`input_pre_wait_${gameId}`)?.value || "15", 10);
    const preCmd = document.getElementById(`input_pre_cmd_${gameId}`)?.value.trim() || "";

    const postSuccess = document.getElementById(`group_post_success_${gameId}`)?.getAttribute("data-val") || "close_all";
    const postFail = document.getElementById(`group_post_fail_${gameId}`)?.getAttribute("data-val") || "kill_all";
    const postDelay = parseInt(document.getElementById(`input_post_delay_${gameId}`)?.value || "3", 10);
    const procsRaw = document.getElementById(`input_post_procs_${gameId}`)?.value.trim() || "";
    const procsList = procsRaw ? procsRaw.split(/[,，\s]+/).filter(Boolean) : [];

    game.process_policy = "custom";
    game.policy_custom_config = {
        pre_start_emulator: preStart,
        pre_kill_stale: preKill,
        pre_wait_sec: isNaN(preWait) ? 15 : preWait,
        pre_launch_cmd: preCmd,
        post_on_success: postSuccess,
        post_on_failure: postFail,
        post_delay_sec: isNaN(postDelay) ? 3 : postDelay,
        extra_kill_processes: procsList
    };
    if (procsList.length > 0) {
        game.game_process_names = procsList;
    }

    try {
        await apiCall("/api/games", "POST", game);

        const tools = (appState.config.tools || []).filter(t => t.game_id === gameId);
        for (const tool of tools) {
            tool.process_policy = "custom";
            tool.auto_start_emulator = preStart;
            tool.close_emulator_after = (postSuccess === "close_all");
            await apiCall("/api/tools", "POST", tool);
        }

        showToast("已保存游戏起停规则", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function switchGamePolicy(gameId, policyKey) {
    const games = appState.config.games || [];
    const game = games.find(g => g.id === gameId);
    if (!game) return;

    game.process_policy = policyKey;
    if (policyKey !== "custom") {
        // 切换预设时同步重置 custom_config，杜绝旧配置暗中覆盖
        let preStart = true, postSuccess = "close_all", postFail = "kill_all";
        if (policyKey === "pipeline") {
            postSuccess = "close_game_only";
        } else if (policyKey === "keep_alive") {
            preStart = false;
            postSuccess = "keep_alive";
            postFail = "keep_alive";
        }
        game.policy_custom_config = {
            pre_start_emulator: preStart,
            pre_kill_stale: false,
            pre_wait_sec: 15,
            pre_launch_cmd: "",
            post_on_success: postSuccess,
            post_on_failure: postFail,
            post_delay_sec: 3,
            extra_kill_processes: game.game_process_names || []
        };
    }

    try {
        await apiCall("/api/games", "POST", game);

        const tools = (appState.config.tools || []).filter(t => t.game_id === gameId);
        for (const tool of tools) {
            tool.process_policy = policyKey;
            if (policyKey === "standard") {
                tool.auto_start_emulator = true;
                tool.close_emulator_after = true;
            } else if (policyKey === "pipeline") {
                tool.auto_start_emulator = true;
                tool.close_emulator_after = false;
            } else if (policyKey === "keep_alive") {
                tool.auto_start_emulator = false;
                tool.close_emulator_after = false;
            }
            await apiCall("/api/tools", "POST", tool);
        }

        const preset = POLICY_PRESET_ITEMS.find(p => p.key === policyKey);
        showToast(`已切换为【${preset ? preset.name : policyKey}】`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("切换策略失败: " + e.message, "#ef4444");
    }
}

export function buildEffectiveRuleSummary(tool, game) {
    const meta = getEffectiveGamePolicyMeta(game);
    const wd = tool.watchdog || {};
    const wdOn = wd.enabled !== false;
    const retries = Number(wd.max_retries ?? 1);
    const retryAct = wd.on_retry_game_action || "keep_game";
    const queueAct = wd.on_stuck_policy === "retry_task" ? "terminate_and_next" : (wd.on_stuck_policy || "terminate_and_next");

    const preTxt = meta.preStart ? "拉起游戏" : "沿用现场";
    const succMap = { close_all: "全关游戏", close_game_only: "仅关客户端", keep_alive: "保持游戏" };
    const failMap = { kill_all: "全杀游戏", keep_alive: "保持现场" };
    const qMap = { terminate_and_next: "继续下一步", abort_queue: "中止序列", ignore: "仅告警忽略" };

    if (!wdOn) {
        return `启动: ${preTxt} → 无看门狗 → 成功: ${succMap[meta.postSuccess] || "全关"}`;
    }
    if (queueAct === "ignore") {
        return `启动: ${preTxt} → 卡死(${wd.max_duration_minutes || 45}m/${wd.log_idle_minutes || 10}m): 仅告警不强杀`;
    }
    const retryTxt = retries > 0
        ? `重试${retries}次(${retryAct === "restart_game" ? "重启游戏+脚本" : "保游戏重跑脚本"})`
        : "不重试";
    return `启动: ${preTxt} → 异常: ${retryTxt} → 最终: 成功[${succMap[meta.postSuccess]}] / 失败[${failMap[meta.postFail]}, ${qMap[queueAct]}]`;
}

export function resolveToolCardRuntimeState(runInfo, presence) {
    const isServiceContext = Boolean(runInfo && runInfo.run_kind === "service");
    const isTaskRunning = Boolean(runInfo && !isServiceContext);
    const webPorts = Array.isArray(presence?.web_ports) && presence.web_ports.length > 0
        ? presence.web_ports
        : (runInfo?.web_port ? [runInfo.web_port] : []);
    const isWebRunning = Boolean(isServiceContext || presence?.web_running);
    const isGuiRunning = Boolean(!isTaskRunning && presence?.gui_running);
    return {
        isTaskRunning,
        isWebRunning,
        isGuiRunning,
        webPorts,
        cardStateClass: isTaskRunning ? "is-running" : (isWebRunning ? "is-service-running" : (isGuiRunning ? "is-gui-running" : ""))
    };
}

export function buildToolRunningBadgeHtml(runInfo, presence = null) {
    const rt = resolveToolCardRuntimeState(runInfo, presence);
    if (rt.isTaskRunning) {
        const phaseText = runInfo.phase === "preparing"
            ? "准备中"
            : (runInfo.phase === "finishing" ? "收尾中" : "运行中");
        const label = (runInfo.source_label && runInfo.trigger_source !== "manual")
            ? `${runInfo.source_label} · ${phaseText}`
            : phaseText;
        return `<span class="tag tag-primary"><span class="live-dot-pulse"></span>${escapeHtml(label)}</span>`;
    }

    const badges = [];
    if (rt.isGuiRunning) {
        badges.push(`<span class="tag tag-gui"><span class="live-dot-pulse"></span>客户端运行中</span>`);
    }
    if (rt.isWebRunning) {
        const portSuffix = rt.webPorts.length > 0 ? ` :${rt.webPorts[0]}` : "";
        badges.push(`<span class="tag tag-service"><span class="live-dot-pulse"></span>Web服务${escapeHtml(portSuffix)}</span>`);
    }
    return badges.join("");
}

export function buildToolRunActionHtml(toolId, isTaskRunning) {
    const safeId = escapeHtml(toolId);
    if (!isTaskRunning) {
        return `
            <button class="btn-icon primary tool-action-icon" onclick="runSingleTool('${safeId}', false, false)" title="运行脚本" aria-label="运行脚本">${ICONS.play}</button>
            <button class="btn-icon tool-action-icon" onclick="runSingleTool('${safeId}', false, true)" title="模拟演练（仅预览启动命令）" aria-label="模拟演练">${ICONS.flask}</button>
        `;
    }
    return `<button class="btn-icon danger-active tool-action-icon" onclick="stopSingleTool('${safeId}')" title="终止正在运行的自动化任务" aria-label="终止脚本">${ICONS.stop}</button>`;
}

export function syncToolCardsRunningState() {
    const runningMap = appState.running_tools || {};
    const presenceMap = uiState.toolPresence || {};
    const tools = appState.config?.tools || [];
    tools.forEach(tool => {
        const cardEl = document.getElementById(`tool_card_${tool.id}`);
        if (!cardEl) return;
        const runInfo = runningMap[tool.id] || null;
        const presence = presenceMap[tool.id] || null;
        const rt = resolveToolCardRuntimeState(runInfo, presence);

        cardEl.classList.toggle("is-running", rt.isTaskRunning);
        cardEl.classList.toggle("is-service-running", !rt.isTaskRunning && rt.isWebRunning);
        cardEl.classList.toggle("is-gui-running", !rt.isTaskRunning && !rt.isWebRunning && rt.isGuiRunning);

        const badgeSlot = document.getElementById(`tool_run_badge_${tool.id}`);
        if (badgeSlot) {
            badgeSlot.innerHTML = buildToolRunningBadgeHtml(runInfo, presence);
        }

        const actionSlot = document.getElementById(`tool_run_action_${tool.id}`);
        if (actionSlot) {
            actionSlot.innerHTML = buildToolRunActionHtml(tool.id, rt.isTaskRunning);
        }

        const guiBtn = document.getElementById(`tool_gui_btn_${tool.id}`);
        if (guiBtn) {
            guiBtn.classList.toggle("is-active-gui", rt.isGuiRunning);
            guiBtn.title = rt.isGuiRunning ? "客户端已在运行中" : "启动客户端 (GUI)";
        }

        const webBtn = document.getElementById(`tool_web_btn_${tool.id}`);
        if (webBtn) {
            webBtn.classList.toggle("is-active-service", rt.isWebRunning);
            webBtn.title = rt.isWebRunning ? "Web 服务在线（点击进入 WebUI 接管面板）" : "拉起并接管 WebUI";
        }
    });
}

export function renderSingleToolCardHtml(tool) {
    const runningMap = appState.running_tools || {};
    const presenceMap = uiState.toolPresence || {};

    const activeGame = (appState.config.games || []).find(g => g.id === tool.game_id) || null;
    const runInfo = runningMap[tool.id] || null;
    const presence = presenceMap[tool.id] || null;
    const rt = resolveToolCardRuntimeState(runInfo, presence);
    const up = tool.update || {};
    const cardId = `tool_card_${tool.id}`;
    const cardCollapsed = isCollapsed(cardId, false);

    const paramsSubId = `sub_tool_params_${tool.id}`;
    const paramsCollapsed = isCollapsed(paramsSubId, false);

    const wdSubId = `sub_tool_wd_${tool.id}`;
    const wdCollapsed = isCollapsed(wdSubId, true);

    const pathsSubId = `sub_tool_paths_${tool.id}`;
    const pathsCollapsed = isCollapsed(pathsSubId, true);

    const metaSubId = `sub_tool_meta_${tool.id}`;
    const metaCollapsed = isCollapsed(metaSubId, true);

    const updateSubId = `sub_tool_update_${tool.id}`;
    const updateCollapsed = isCollapsed(updateSubId, true);

    const wd = tool.watchdog || {};
    const wdEnabled = wd.enabled !== undefined ? wd.enabled : true;
    const wdMax = wd.max_duration_minutes || 45;
    const wdIdle = wd.log_idle_minutes || 10;
    const wdMinRt = wd.min_runtime_seconds !== undefined ? wd.min_runtime_seconds : 5;
    const wdRetries = wd.max_retries !== undefined ? wd.max_retries : 1;
    const wdRetryGame = wd.on_retry_game_action || "keep_game";
    const wdMonGame = wd.monitor_game_process !== undefined ? wd.monitor_game_process : true;
    const wdLogEv = wd.enable_log_events !== undefined ? wd.enable_log_events : true;
    const wdBlockMode = wd.block_action_mode || "soft_alert";
    const wdRestartGrace = wd.game_restart_grace_seconds !== undefined ? wd.game_restart_grace_seconds : 90;
    const wdResident = Boolean(wd.resident_mode);
    const wdGameExitDone = Boolean(wd.treat_game_exit_as_done);
    const wdBlockedKws = (wd.log_blocked_keywords || []).join(", ");
    const wdPolicy = wd.on_stuck_policy === "retry_task" ? "terminate_and_next" : (wd.on_stuck_policy || "terminate_and_next");

    const toolAdapterId = tool.adapter_id || "generic";
    const adapterDisplayName = getAdapterDisplayName(toolAdapterId);
    const adapterBadgeHtml = `<span class="tag ${toolAdapterId === 'generic' ? '' : 'tag-primary'}">${escapeHtml(adapterDisplayName)}</span>`;

    const gameOptions = [
        { value: "", label: "未归类" },
        ...(appState.config.games || []).map(g => ({ value: g.id, label: g.name }))
    ];

    const gameSelectHtml = renderGabSelectHtml(`tool_game_id_${tool.id}`, gameOptions, tool.game_id || "", (val) => onToolGameChange(tool.id, val), "width:100%;", "compact");
    const summaryText = buildEffectiveRuleSummary(tool, activeGame);
    const latestVerText = up.latest_version || "未检测";
    const hasGithubRepo = Boolean((up.github_repo || "").trim());
    const remoteLinkTitle = hasGithubRepo
        ? "点击用默认浏览器打开对应的 GitHub 页面"
        : "请先在「基础属性」中填写 GitHub 仓库 (owner/repo)";

    return `
    <div id="${cardId}" class="collapsible-card tool-card ${rt.cardStateClass} ${cardCollapsed ? 'is-collapsed' : ''}" oncontextmenu="showToolContextMenu(event, '${tool.id}')">
        <div class="collapsible-header" onclick="toggleCollapsible('${cardId}')">
            <div class="collapsible-title">
                ${ICONS.chevron}
                ${getToolAvatarHtml(tool)}
                <div class="tool-card-min-w">
                    <div class="tool-card-head-row">
                        <span class="tool-card-title-text">${escapeHtml(tool.name)}</span>
                        ${adapterBadgeHtml}
                        <span id="tool_run_badge_${tool.id}">${buildToolRunningBadgeHtml(runInfo, presence)}</span>
                    </div>
                    <div class="tool-card-sub-row">
                        版本 <code id="tool_header_ver_${tool.id}">${escapeHtml(up.current_version || "未知")}</code> · ${tool.root_dir ? "已绑定" : "未绑定"}
                    </div>
                </div>
            </div>
            <div class="collapsible-actions tool-card-actions" onclick="event.stopPropagation()">
                <span id="tool_run_action_${tool.id}" class="tool-run-action-slot">
                    ${buildToolRunActionHtml(tool.id, rt.isTaskRunning)}
                </span>
                <button id="tool_gui_btn_${tool.id}" class="btn-icon tool-action-icon ${rt.isGuiRunning ? 'is-active-gui' : ''}" onclick="launchToolGuiOnly('${tool.id}')" title="${rt.isGuiRunning ? '客户端已在运行中' : '启动客户端 (GUI)'}" aria-label="启动客户端">${ICONS.window}</button>
                <button class="btn-icon tool-action-icon" onclick="openAdapterSettings('${tool.id}')" title="适配器设置与目录探测" aria-label="适配器设置">${ICONS.sliders}</button>
                ${(tool.web_ui_url || "").trim() ? `
                    <button id="tool_web_btn_${tool.id}" class="btn-icon tool-action-icon ${rt.isWebRunning ? 'is-active-service' : ''}" onclick="openToolWebUiInGab('${tool.id}')" title="${rt.isWebRunning ? 'Web 服务在线（点击进入 WebUI 接管面板）' : '拉起并接管 WebUI'}" aria-label="接管 WebUI">${ICONS.externalLink}</button>
                ` : ""}
                <span class="tool-header-divider"></span>
                <button class="btn-icon tool-action-icon" onclick="cloneToolConfig('${tool.id}')" title="复制脚本流程 (生成副本)" aria-label="复制脚本">${ICONS.copy}</button>
                <button class="btn-icon danger tool-action-icon" onclick="deleteTool('${tool.id}')" title="移除脚本" aria-label="移除脚本">${ICONS.trash}</button>
            </div>
        </div>

        <div class="collapsible-body" style="display:flex; flex-direction:column; gap:10px;">
            <div class="policy-summary-strip" id="tool_rule_summary_${tool.id}">
                <b>生效链路:</b>
                <span>${escapeHtml(summaryText)}</span>
            </div>

            <!-- 板块 1：启动参数 -->
            <div id="${paramsSubId}" class="collapsible-sub ${paramsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${paramsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.sliders}
                        <span>启动参数</span>
                    </div>
                    <span class="tag tag-primary">CLI</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px; flex-wrap:wrap; gap:4px;">
                            <label style="font-size:11.5px; font-weight:700; color:var(--text-primary); margin-bottom:0;">命令行参数</label>
                            <div id="tool_cli_presets_${tool.id}" style="display:flex; gap:4px; flex-wrap:wrap;"></div>
                        </div>
                        <input id="tool_cli_args_${tool.id}" class="input font-mono tool-cli-args-input" value="${escapeHtml(tool.cli_args || '')}" oninput="syncCheckboxesFromInput('${tool.id}')" placeholder="留空或填写脚本启动参数">
                    </div>
                    ${(!activeGame || activeGame.platform === "emulator") ? `
                    <div class="tool-emu-override-row">
                        <div class="tool-emu-override-info">
                            <span class="tool-emu-override-label">覆盖模拟器实例索引</span>
                            <span class="tool-emu-override-hint">留空跟随所属游戏默认${activeGame ? ` (#${activeGame.emulator_index ?? 0})` : ""}，填写数字可单卡切号多开</span>
                        </div>
                        <input id="tool_emu_idx_override_${tool.id}" type="number" min="0" max="64" class="input tool-emu-override-input" value="${tool.emulator_index_override !== null && tool.emulator_index_override !== undefined ? tool.emulator_index_override : ''}" placeholder="默认">
                    </div>` : ""}

                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
                            <div style="font-size:11.5px; font-weight:600; color:var(--text-secondary);">参数对照表</div>
                            <button type="button" class="btn btn-sm" style="font-size:11px; padding:1px 6px; height:21px;" onclick="refreshCliOptionsForTool('${tool.id}')">刷新</button>
                        </div>
                        <div id="tool_cli_checklist_${tool.id}" class="cli-options-checklist">
                            <div style="color:var(--text-secondary); font-size:11px; padding:6px;">载入中...</div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 2：看门狗与自愈 (Watchdog) -->
            <div id="${wdSubId}" class="collapsible-sub ${wdCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${wdSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                        <span>监控与自愈 (Watchdog)</span>
                    </div>
                    <span id="wd_badge_${tool.id}" class="tag ${wdEnabled ? 'tag-active' : ''}">${wdEnabled ? `${wdMax}m/${wdIdle}m · 重试${wdRetries}次` : '未启用'}</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:8px;">
                    <!-- 顶层主控条 -->
                    <div class="wd-master-bar">
                        <label class="wd-master-switch">
                            <input type="checkbox" class="gab-switch" id="tool_wd_enabled_${tool.id}" ${wdEnabled ? 'checked' : ''} onchange="onWatchdogMasterToggle('${tool.id}')">
                            <span>启用监控与自愈</span>
                        </label>
                        <span id="wd_master_hint_${tool.id}" class="wd-master-hint">${wdEnabled ? '全天候守护运行中' : '已停用，脚本不受限运行'}</span>
                    </div>

                    <!-- 监控与自愈三阶段闭环 (留白呼吸感，去嵌套，适度圆角) -->
                    <div id="wd_sections_${tool.id}" class="wd-sections-container ${wdEnabled ? '' : 'is-disabled'}">
                        <!-- 阶段 1：监控采集 (MONITOR) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">01</span> 监控采集</span>
                                <span class="wd-field-unit">输入源</span>
                            </div>
                            <div class="wd-grid-2">
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_mon_game_${tool.id}" ${wdMonGame ? 'checked' : ''} onchange="onWatchdogMonGameToggle('${tool.id}')">
                                        <span>游戏进程存活感知</span>
                                    </label>
                                </div>
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_log_ev_${tool.id}" ${wdLogEv ? 'checked' : ''} onchange="onWatchdogLogEvToggle('${tool.id}')">
                                        <span>终端与日志事件监听</span>
                                    </label>
                                </div>
                            </div>
                        </div>

                        <!-- 阶段 2：判定规则 (JUDGE) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">02</span> 判定规则</span>
                                <span class="wd-field-unit">匹配状态结论</span>
                            </div>

                            <!-- 异常卡死判定部分 -->
                            <div style="display:flex; flex-direction:column; gap:10px;">
                                <div class="wd-section-lead red">● 异常与卡死判定 (命中任一即判定卡死)</div>
                                <div class="wd-grid-3">
                                    <div>
                                        <label class="wd-field-label"><span>总运行超时</span><span class="wd-field-unit">分</span></label>
                                        <input type="number" id="tool_wd_max_${tool.id}" class="input input-sm" value="${wdMax}" min="1" max="360" oninput="refreshToolSummaryLive('${tool.id}')">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>静默停滞</span><span class="wd-field-unit">分</span></label>
                                        <input type="number" id="tool_wd_idle_${tool.id}" class="input input-sm" value="${wdIdle}" min="1" max="120" oninput="refreshToolSummaryLive('${tool.id}')">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>启动闪退</span><span class="wd-field-unit">秒(0关)</span></label>
                                        <input type="number" id="tool_wd_min_rt_${tool.id}" class="input input-sm" value="${wdMinRt}" min="0" max="60">
                                    </div>
                                </div>

                                <div class="wd-grid-2" style="align-items:flex-end;">
                                    <div id="wrap_wd_liveness_${tool.id}" style="${wdMonGame ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-field-label"><span>重启允许宽限</span><span class="wd-field-unit">秒</span></label>
                                        <input type="number" id="tool_wd_restart_grace_${tool.id}" class="input input-sm" value="${wdRestartGrace}" min="15" max="300" ${wdMonGame ? '' : 'disabled'}>
                                    </div>
                                    <div id="wrap_wd_semantic_mode_${tool.id}" style="${wdLogEv ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-field-label"><span>阻塞处置模式</span></label>
                                        <div class="tactical-pill-group" id="group_wd_block_mode_${tool.id}" data-val="${wdBlockMode}">
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'idle_confirm' ? 'active' : ''}" data-val="idle_confirm" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'idle_confirm');">停滞12秒介入</button>
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'soft_alert' ? 'active' : ''}" data-val="soft_alert" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'soft_alert');">仅事后告警</button>
                                        </div>
                                    </div>
                                </div>

                                <div id="wrap_wd_semantic_${tool.id}" style="${wdLogEv ? '' : 'opacity:0.35; pointer-events:none;'}">
                                    <label class="wd-field-label"><span>阻塞关键词</span><span class="wd-field-unit">逗号分隔</span></label>
                                    <input id="tool_wd_blocked_kws_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${escapeHtml(wdBlockedKws)}" placeholder="连接已断开, 账号被顶下线, 致命错误" ${wdLogEv ? '' : 'disabled'}>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <!-- 顺利完成判定部分 -->
                            <div style="display:flex; flex-direction:column; gap:8px;">
                                <div class="wd-section-lead green">● 顺利完成判定</div>
                                <div class="wd-grid-2">
                                    <div class="wd-mode-card" id="wrap_wd_game_exit_done_${tool.id}" style="${wdMonGame ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-switch-inline">
                                            <input type="checkbox" class="gab-switch" id="tool_wd_game_exit_done_${tool.id}" ${wdGameExitDone ? 'checked' : ''} ${wdMonGame ? '' : 'disabled'}>
                                            <span>黑盒完结：游戏退出且脚本静默即完成</span>
                                        </label>
                                    </div>
                                    <div class="wd-mode-card" style="color:#64748b; font-size:11.5px;">
                                        <span>日志输出完成信号 (All tasks completed / 退出码0)</span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- 阶段 3：响应动作 (ACTION) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">03</span> 响应动作</span>
                                <span class="wd-field-unit">处置与调度</span>
                            </div>

                            <!-- 卡死处置动作 -->
                            <div style="display:flex; flex-direction:column; gap:10px;">
                                <div class="wd-section-lead red">● 异常卡死时处置</div>
                                <div class="wd-grid-2">
                                    <div>
                                        <label class="wd-field-label"><span>自动重试次数</span><span class="wd-field-unit">0~5次 (0不重试)</span></label>
                                        <input type="number" id="tool_wd_retries_${tool.id}" class="input input-sm" value="${wdRetries}" min="0" max="5" oninput="onWatchdogRetriesChange('${tool.id}'); refreshToolSummaryLive('${tool.id}');">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>重试环境处置</span><span id="hint_wd_retry_${tool.id}" class="wd-field-unit" style="color:${wdRetries > 0 ? '#10b981' : '#64748b'}">${wdRetries > 0 ? '生效中' : '重试=0时不生效'}</span></label>
                                        <div class="tactical-pill-group ${wdRetries > 0 ? '' : 'is-disabled'}" id="group_wd_retry_game_${tool.id}" data-val="${wdRetryGame}">
                                            <button type="button" class="tactical-pill ${wdRetryGame === 'keep_game' ? 'active' : ''}" data-val="keep_game" onclick="selectTacticalPill('group_wd_retry_game_${tool.id}', 'keep_game'); refreshToolSummaryLive('${tool.id}');">保持游戏</button>
                                            <button type="button" class="tactical-pill ${wdRetryGame === 'restart_game' ? 'active' : ''}" data-val="restart_game" onclick="selectTacticalPill('group_wd_retry_game_${tool.id}', 'restart_game'); refreshToolSummaryLive('${tool.id}');">重启游戏与脚本</button>
                                        </div>
                                    </div>
                                </div>

                                <div>
                                    <label class="wd-field-label"><span>重试耗尽后队列动作</span></label>
                                    <div class="tactical-pill-group cols-3" id="group_wd_policy_${tool.id}" data-val="${wdPolicy}">
                                        <button type="button" class="tactical-pill ${wdPolicy === 'terminate_and_next' ? 'active' : ''}" data-val="terminate_and_next" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'terminate_and_next'); refreshToolSummaryLive('${tool.id}');">继续下一步</button>
                                        <button type="button" class="tactical-pill ${wdPolicy === 'abort_queue' ? 'active' : ''}" data-val="abort_queue" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'abort_queue'); refreshToolSummaryLive('${tool.id}');">中止整条序列</button>
                                        <button type="button" class="tactical-pill ${wdPolicy === 'ignore' ? 'active' : ''}" data-val="ignore" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'ignore'); refreshToolSummaryLive('${tool.id}');">仅记录忽略</button>
                                    </div>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <!-- 顺利完成动作 -->
                            <div style="display:flex; flex-direction:column; gap:6px;">
                                <div class="wd-section-lead green">● 顺利完成时收尾</div>
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_resident_${tool.id}" ${wdResident ? 'checked' : ''}>
                                        <span>常驻保留窗口 (完成后不退出进程，保留界面供人工操作)</span>
                                    </label>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 3：路径设置 -->
            <div id="${pathsSubId}" class="collapsible-sub ${pathsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${pathsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.folder}
                        <span>路径设置</span>
                    </div>
                    <span class="tag">${tool.root_dir ? "已绑定" : "未绑定"}</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">安装根目录</label>
                        <div class="input-group">
                            <input id="tool_root_dir_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.root_dir || '')}" placeholder="如 D:\\Tools\\MyScript">
                            <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('tool_root_dir_${tool.id}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">执行程序 (CLI)</label>
                            <div class="input-group">
                                <input id="tool_cli_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.cli_exec_path || '')}" placeholder="run.py / script.exe">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_cli_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">前端程序 (GUI)</label>
                            <div class="input-group">
                                <input id="tool_gui_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.gui_exec_path || '')}" placeholder="gui.exe (选填)">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_gui_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">外部日志路径 (选填，留空则用控制台流)</label>
                        <div class="input-group">
                            <input id="tool_ext_log_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.external_log_path || '')}" placeholder="如 .log/log.txt">
                            <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_ext_log_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 4：基础属性 -->
            <div id="${metaSubId}" class="collapsible-sub ${metaCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${metaSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.settings}
                        <span>基础属性</span>
                    </div>
                    <span class="tag">属性</span>
                </div>
                <div class="collapsible-sub-body" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">工具名称</label>
                        <input id="tool_name_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(tool.name || '')}">
                    </div>
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">所属游戏</label>
                        ${gameSelectHtml}
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">GitHub 仓库</label>
                        <input id="tool_repo_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(up.github_repo || '')}" placeholder="owner/repo">
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">Web 地址 (可选)</label>
                        <input id="tool_web_url_${tool.id}" class="input input-sm" value="${escapeHtml(tool.web_ui_url || '')}" placeholder="http://127.0.0.1:8080">
                    </div>
                </div>
            </div>

            <!-- 板块 5：版本更新 -->
            <div id="${updateSubId}" class="collapsible-sub ${updateCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${updateSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.download}
                        <span>版本更新</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span id="tool_upd_tag_ver_${tool.id}" class="tag">本地: ${escapeHtml(up.current_version || "未知")}</span>
                        <span class="tag">最新: ${escapeHtml(up.latest_version || "未检测")}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
                    <div style="font-size:12px; color:var(--text-secondary); line-height:1.6;">
                        <div>本地：<b id="tool_upd_body_ver_${tool.id}" class="tool-local-ver-text">${escapeHtml(up.current_version || "未知")}</b> · 最新：<button type="button" class="tool-remote-ver-link ${hasGithubRepo ? '' : 'is-unconfigured'}" onclick="openToolGithubVersion('${tool.id}')" title="${escapeHtml(remoteLinkTitle)}"><span>${escapeHtml(latestVerText)}</span>${ICONS.externalLink}</button></div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span id="tool_upd_status_${tool.id}" style="font-size:12px; color:var(--c-active); font-weight:500; display:none;"></span>
                        <button class="btn btn-sm" onclick="checkSingleToolUpdate('${tool.id}')">
                            ${ICONS.refresh}
                            <span>检测</span>
                        </button>
                        <button id="btn_tool_upd_${tool.id}" class="btn btn-sm btn-primary" onclick="executeSingleToolUpdate('${tool.id}')">
                            ${ICONS.download}
                            <span>更新</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- 底部保存栏 -->
            <div class="tool-card-footer">
                <button class="btn btn-primary" onclick="saveToolConfigFromCard('${tool.id}')">
                    ${ICONS.save}
                    <span>保存配置</span>
                </button>
            </div>
        </div>
    </div>`;
}

export function onWatchdogMasterToggle(toolId) {
    const chk = document.getElementById(`tool_wd_enabled_${toolId}`);
    const box = document.getElementById(`wd_sections_${toolId}`);
    const hint = document.getElementById(`wd_master_hint_${toolId}`);
    if (!chk || !box) return;
    if (chk.checked) {
        box.classList.remove("is-disabled");
        if (hint) hint.textContent = "全天候守护运行中";
    } else {
        box.classList.add("is-disabled");
        if (hint) hint.textContent = "已停用，脚本不受限运行";
    }
    refreshToolSummaryLive(toolId);
}

export function onWatchdogMonGameToggle(toolId) {
    const chk = document.getElementById(`tool_wd_mon_game_${toolId}`);
    const wrapLiveness = document.getElementById(`wrap_wd_liveness_${toolId}`);
    const wrapExitDone = document.getElementById(`wrap_wd_game_exit_done_${toolId}`);
    const inputGrace = document.getElementById(`tool_wd_restart_grace_${toolId}`);
    const chkExitDone = document.getElementById(`tool_wd_game_exit_done_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapLiveness) {
        wrapLiveness.style.opacity = enabled ? "" : "0.38";
        wrapLiveness.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapExitDone) {
        wrapExitDone.style.opacity = enabled ? "" : "0.38";
        wrapExitDone.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputGrace) inputGrace.disabled = !enabled;
    if (chkExitDone) chkExitDone.disabled = !enabled;
}

export function onWatchdogRetriesChange(toolId) {
    const retriesEl = document.getElementById(`tool_wd_retries_${toolId}`);
    const envGroup = document.getElementById(`group_wd_retry_game_${toolId}`);
    const hintEl = document.getElementById(`hint_wd_retry_${toolId}`);
    if (!retriesEl || !envGroup) return;
    const r = parseInt(retriesEl.value || "0", 10);
    if (r > 0) {
        envGroup.classList.remove("is-disabled");
        if (hintEl) {
            hintEl.textContent = "生效中";
            hintEl.style.color = "#10b981";
        }
    } else {
        envGroup.classList.add("is-disabled");
        if (hintEl) {
            hintEl.textContent = "重试=0时不生效";
            hintEl.style.color = "#64748b";
        }
    }
}

export function onWatchdogLogEvToggle(toolId) {
    const chk = document.getElementById(`tool_wd_log_ev_${toolId}`);
    const wrapSemantic = document.getElementById(`wrap_wd_semantic_${toolId}`);
    const wrapMode = document.getElementById(`wrap_wd_semantic_mode_${toolId}`);
    const inputKws = document.getElementById(`tool_wd_blocked_kws_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapSemantic) {
        wrapSemantic.style.opacity = enabled ? "" : "0.35";
        wrapSemantic.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapMode) {
        wrapMode.style.opacity = enabled ? "" : "0.35";
        wrapMode.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputKws) inputKws.disabled = !enabled;
}

export function refreshToolSummaryLive(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const el = document.getElementById(`tool_rule_summary_${toolId}`);
    if (!tool || !el) return;
    const activeGame = (appState.config.games || []).find(g => g.id === tool.game_id) || null;
    const cloned = JSON.parse(JSON.stringify(tool));
    cloned.watchdog = cloned.watchdog || {};
    const wdEnEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    const wdEnabled = wdEnEl ? wdEnEl.checked : true;
    cloned.watchdog.enabled = wdEnabled;
    const wdMax = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
    const wdIdle = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
    const wdRetries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "0", 10);
    cloned.watchdog.max_duration_minutes = wdMax;
    cloned.watchdog.log_idle_minutes = wdIdle;
    cloned.watchdog.max_retries = wdRetries;
    cloned.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
    cloned.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
    
    // 同步更新看门狗徽章与提示
    const badgeEl = document.getElementById(`wd_badge_${toolId}`);
    if (badgeEl) {
        if (wdEnabled) {
            badgeEl.className = "tag tag-active";
            badgeEl.textContent = `${wdMax}m/${wdIdle}m · 重试${wdRetries}次`;
        } else {
            badgeEl.className = "tag";
            badgeEl.textContent = "未启用";
        }
    }
    const hintEl = document.getElementById(`wd_master_hint_${toolId}`);
    if (hintEl) {
        hintEl.textContent = wdEnabled ? "全天候守护运行中" : "已停用，脚本不受限运行";
    }

    const span = el.querySelector("span");
    if (span) span.textContent = buildEffectiveRuleSummary(cloned, activeGame);
}

export function addToolToActiveGame() {
    if (uiState.currentActiveGameId && uiState.currentActiveGameId !== "uncategorized") {
        addToolToGame(uiState.currentActiveGameId);
    } else {
        openCreateGameModal();
    }
}

// 核心渲染：一体化浏览器标签页 + 游戏基础设置与进程策略舱 + 名下挂载脚本库
export function renderToolsGrid() {
    const tabsContainer = document.getElementById("gameTabsContainer");
    const baseSettingsContainer = document.getElementById("gameActiveBaseSettingsContainer");
    const countTag = document.getElementById("currentMountedCountTag");
    const toolsContainer = document.getElementById("toolsGridContainer");
    if (!toolsContainer) return;

    const games = appState.config.games || [];
    const tools = appState.config.tools || [];

    const policyLabelMap = {
        standard: "标准全自动",
        pipeline: "流水线串联",
        keep_alive: "前台保活",
        night_idle: "夜间挂机"
    };

    if (games.length === 0 && tools.length === 0) {
        if (tabsContainer) tabsContainer.innerHTML = "";
        if (baseSettingsContainer) baseSettingsContainer.innerHTML = "";
        if (countTag) countTag.textContent = "0 个脚本";
        toolsContainer.innerHTML = `
        <div style="grid-column:1/-1; padding:40px 20px; text-align:center; background:var(--bg-card); border:1px dashed var(--border-subtle); border-radius:12px;">
            <div style="font-size:16px; font-weight:700; color:var(--text-primary); margin-bottom:8px;">暂无纳管的游戏与脚本</div>
            <div style="font-size:13px; color:var(--text-secondary); margin-bottom:16px;">请点击右上方的【新建游戏】创建您的第一款二游，并在游戏标签页下添加脚本程序。</div>
            <button class="btn btn-primary" onclick="openCreateGameModal()">${ICONS.play} <span>立即新建游戏</span></button>
        </div>`;
        return;
    }

    const uncatTools = tools.filter(t => !games.some(g => g.id === t.game_id));

    // 确保当前选中的游戏 ID 有效
    const hasActive = games.some(g => g.id === uiState.currentActiveGameId) || (uiState.currentActiveGameId === "uncategorized" && uncatTools.length > 0);
    if (!hasActive) {
        if (games.length > 0) {
            uiState.currentActiveGameId = games[0].id;
        } else if (uncatTools.length > 0) {
            uiState.currentActiveGameId = "uncategorized";
        } else {
            uiState.currentActiveGameId = "";
        }
        localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
    }

    // 1. 渲染横向浏览器式游戏标签页 (Browser Tabs)
    if (tabsContainer) {
        let tabsHtml = games.map(game => {
            const count = tools.filter(t => t.game_id === game.id).length;
            const isActive = game.id === uiState.currentActiveGameId;
            return `
            <div class="game-tab-item ${isActive ? 'active' : ''}" onclick="selectGameTab('${game.id}')" title="${escapeHtml(game.name)}">
                ${getGameIconHtml(game, true)}
                <span class="game-tab-name">${escapeHtml(game.name)}</span>
                <span class="game-tab-badge">${count}</span>
            </div>`;
        }).join("");

        if (uncatTools.length > 0) {
            const isUncatActive = uiState.currentActiveGameId === "uncategorized";
            tabsHtml += `
            <div class="game-tab-item ${isUncatActive ? 'active' : ''}" onclick="selectGameTab('uncategorized')" title="未归类脚本">
                <div style="width:17px; height:17px; display:flex; align-items:center; justify-content:center; color:var(--text-secondary);">${ICONS.folder}</div>
                <span class="game-tab-name">未归类脚本</span>
                <span class="game-tab-badge">${uncatTools.length}</span>
            </div>`;
        }
        tabsContainer.innerHTML = tabsHtml;
    }

    // 2. 渲染当前游戏标签页的基础设置与进程管控策略 (去外框，直接排版)
    if (baseSettingsContainer) {
        if (uiState.currentActiveGameId === "uncategorized") {
            baseSettingsContainer.innerHTML = `
            <div class="game-env-header-row" style="padding-bottom:10px;">
                <div class="game-env-info-left">
                    <div class="game-env-avatar" style="display:flex; align-items:center; justify-content:center; color:var(--text-secondary);">${ICONS.folder}</div>
                    <div>
                        <div style="display:flex; align-items:center; gap:8px;">
                            <span class="game-env-title">未归类脚本</span>
                            <span class="tag">共 ${uncatTools.length} 个</span>
                        </div>
                    </div>
                </div>
                <div class="game-env-actions-right">
                    <button class="btn btn-primary btn-sm" onclick="openCreateGameModal()">
                        ${ICONS.play} <span>为这些脚本新建游戏</span>
                    </button>
                </div>
            </div>`;
        } else {
            const activeGame = games.find(g => g.id === uiState.currentActiveGameId);
            if (activeGame) {
                const count = tools.filter(t => t.game_id === activeGame.id).length;
                const platformBadge = activeGame.platform === "pc"
                    ? `<span class="tag" style="flex-shrink:0;">PC</span>`
                    : `<span class="tag tag-primary" style="flex-shrink:0;">模拟器</span>`;
                const pathParts = [];
                const pathTitles = [];
                if (activeGame.platform === "emulator" && activeGame.emulator_dir) {
                    const idxText = `索引 #${activeGame.emulator_index || 0}`;
                    pathParts.push(`<code>${escapeHtml(activeGame.emulator_dir)}</code> · ${idxText}`);
                    pathTitles.push(`${activeGame.emulator_dir} · ${idxText}`);
                }
                if (activeGame.game_exec_path) {
                    pathParts.push(`<code>${escapeHtml(activeGame.game_exec_path)}</code>`);
                    pathTitles.push(activeGame.game_exec_path);
                }
                const pathSummaryHtml = pathParts.length > 0
                    ? `<span class="game-env-path-summary" title="${escapeHtml(pathTitles.join(" · "))}">${pathParts.join(" · ")}</span>`
                    : "";

                baseSettingsContainer.innerHTML = `
                <div class="game-env-header-row">
                    <div class="game-env-info-left">
                        ${getGameIconHtml(activeGame, false)}
                        <div class="game-env-meta-row">
                            <span class="game-env-title" title="${escapeHtml(activeGame.name)}">${escapeHtml(activeGame.name)}</span>
                            ${platformBadge}
                            ${pathSummaryHtml}
                        </div>
                    </div>
                    <div class="game-env-actions-right">
                        <button class="btn btn-sm btn-game-launch" onclick="launchGameClient('${activeGame.id}')" title="直接启动当前游戏程序或关联模拟器">
                            ${ICONS.play}
                            <span>启动游戏</span>
                        </button>
                        <button class="btn btn-sm" onclick="openEditGameModal('${activeGame.id}')" title="编辑游戏属性、游戏路径与模拟器目录">
                            ${ICONS.settings}
                            <span>编辑游戏</span>
                        </button>
                        <button class="btn-icon danger" style="height:28px; width:28px;" onclick="deleteGame('${activeGame.id}')" title="删除游戏条目">
                            ${ICONS.trash}
                        </button>
                    </div>
                </div>

                <!-- 进程管控策略 (直接排版在标签页中，无多余外框) -->
                ${renderPolicySelectorHtml(activeGame)}`;
            } else {
                baseSettingsContainer.innerHTML = "";
            }
        }
    }

    // 3. 渲染当前游戏下属的各个脚本卡片
    const currentTools = uiState.currentActiveGameId === "uncategorized"
        ? uncatTools
        : tools.filter(t => t.game_id === uiState.currentActiveGameId);

    if (countTag) {
        countTag.textContent = `${currentTools.length}`;
    }

    if (currentTools.length === 0) {
        const activeGame = games.find(g => g.id === uiState.currentActiveGameId);
        const gName = activeGame ? activeGame.name : "当前游戏";
        toolsContainer.innerHTML = `
        <div style="grid-column:1/-1; padding:32px 20px; text-align:center; background:var(--bg-surface); border:1px dashed var(--border-subtle); border-radius:12px;">
            <div style="font-size:13.5px; font-weight:600; color:var(--text-secondary); margin-bottom:12px;">暂未添加脚本，点击下方按钮添加。</div>
            <button class="btn btn-primary" onclick="addToolToGame('${uiState.currentActiveGameId}')">+ 为【${escapeHtml(gName)}】添加脚本</button>
        </div>`;
    } else {
        toolsContainer.innerHTML = currentTools.map(t => renderSingleToolCardHtml(t)).join("");
    }

    // 4. 异步填充当前展示工具的 CLI checklist (默认仅使用本地缓存或静态声明，绝不隐式拉起进程探测)
    currentTools.forEach(tool => {
        initCliChecklistForTool(tool, false, false);
    });
}


export let gameExecPreviewTimer = null;

export function onModalGameExecPathInput() {
    clearTimeout(gameExecPreviewTimer);
    gameExecPreviewTimer = setTimeout(() => {
        refreshModalGameIconPreview();
    }, 250);
}

export function refreshModalGameIconPreview() {
    const previewEl = document.getElementById("modalGameIconPreview");
    const hintEl = document.getElementById("modalGameIconHint");
    if (!previewEl) return;

    const execPath = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const androidPkg = (document.getElementById("modalGameAndroidPkg")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const iconKey = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const gameName = (document.getElementById("modalGameName")?.value || "").trim();
    const fallbackHtml = getGameFallbackIconHtml({ icon_key: iconKey, name: gameName }, false);

    if (!execPath && !androidPkg) {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = "填入本地图标路径或关联 Android 包名后自动读取游戏图标";
            hintEl.style.color = "var(--text-secondary)";
        }
        return;
    }

    const iconUrl = `${buildGameIconUrl(execPath, androidPkg, emuDir, 64)}&_t=${Date.now()}`;
    const img = document.createElement("img");
    img.alt = "图标预览";
    img.onload = () => {
        if (hintEl) {
            hintEl.textContent = execPath ? "已直读该路径可执行文件图标" : `已加载缓存的包名图标 (${androidPkg})`;
            hintEl.style.color = "#10b981";
        }
    };
    img.onerror = () => {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = androidPkg && !execPath
                ? "暂未缓存该包名图标，点击「扫描包名」关联可自动从模拟器提取"
                : "未找到目标文件或无可提取图标，将使用默认图标";
            hintEl.style.color = "#f59e0b";
        }
    };
    img.src = iconUrl;
    previewEl.innerHTML = "";
    previewEl.appendChild(img);
}

export async function pickGameExecForModal() {
    const curVal = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    let initDir = "";
    if (curVal) {
        const idx = Math.max(curVal.lastIndexOf("\\"), curVal.lastIndexOf("/"));
        initDir = idx > 0 ? curVal.substring(0, idx) : curVal;
    } else if (emuDir) {
        initDir = emuDir;
    }

    const pick = await apiCall("/api/dialog/pick", "POST", {
        mode: "file",
        initial_dir: initDir,
        title: "选择游戏可执行文件或快捷方式",
        filetypes: [
            ["可执行文件与图标", "*.exe;*.lnk;*.ico;*.png"],
            ["所有文件", "*.*"]
        ]
    });
    if (pick.success && pick.path) {
        const inputEl = document.getElementById("modalGameExecPath");
        if (inputEl) inputEl.value = pick.path;
        refreshModalGameIconPreview();

        const procInput = document.getElementById("modalGameProcesses");
        if (procInput && !procInput.value.trim() && pick.path.toLowerCase().endsWith(".exe")) {
            const sepIdx = Math.max(pick.path.lastIndexOf("\\"), pick.path.lastIndexOf("/"));
            const exeName = sepIdx >= 0 ? pick.path.substring(sepIdx + 1) : pick.path;
            if (exeName) procInput.value = exeName;
        }
    }
}

export function openCreateGameModal() {
    document.getElementById("gameModalTitle").textContent = "新建游戏";
    document.getElementById("modalGameId").value = "";
    document.getElementById("modalGameIconKey").value = "generic";
    document.getElementById("modalGameName").value = "";
    document.getElementById("modalGameExecPath").value = "";
    setGabSelectVal("modalGamePlatform", "emulator", true);
    document.getElementById("modalGameEmuDir").value = "";
    document.getElementById("modalGameEmuIndex").value = 0;
    const pkgEl = document.getElementById("modalGameAndroidPkg");
    const adbEl = document.getElementById("modalGameAdbAddr");
    if (pkgEl) pkgEl.value = "";
    if (adbEl) adbEl.value = "";
    const pkgListEl = document.getElementById("modalGamePkgList");
    if (pkgListEl) { pkgListEl.style.display = "none"; pkgListEl.innerHTML = ""; }
    document.getElementById("modalGameProcesses").value = "";
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

export function openEditGameModal(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    document.getElementById("gameModalTitle").textContent = "编辑游戏";
    document.getElementById("modalGameId").value = game.id;
    document.getElementById("modalGameIconKey").value = game.icon_key || "generic";
    document.getElementById("modalGameName").value = game.name || "";
    document.getElementById("modalGameExecPath").value = game.game_exec_path || "";
    setGabSelectVal("modalGamePlatform", game.platform || "emulator", true);
    document.getElementById("modalGameEmuDir").value = game.emulator_dir || "";
    document.getElementById("modalGameEmuIndex").value = game.emulator_index ?? 0;
    const pkgEl = document.getElementById("modalGameAndroidPkg");
    const adbEl = document.getElementById("modalGameAdbAddr");
    if (pkgEl) pkgEl.value = game.android_package || "";
    if (adbEl) adbEl.value = game.adb_address || "";
    const pkgListEl = document.getElementById("modalGamePkgList");
    if (pkgListEl) { pkgListEl.style.display = "none"; pkgListEl.innerHTML = ""; }
    document.getElementById("modalGameProcesses").value = (game.game_process_names || []).join(", ");
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

export function onGamePlatformChange() {
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const emuRow = document.getElementById("modalGameEmuRow");
    if (emuRow) {
        emuRow.style.display = platform === "emulator" ? "block" : "none";
    }
    const execLabel = document.getElementById("modalGameExecLabel");
    if (execLabel) {
        execLabel.textContent = platform === "pc"
            ? "游戏路径 (可执行文件，用于启动与读取图标)"
            : "游戏图标 / 备用快捷方式路径 (选填)";
    }
    const execInput = document.getElementById("modalGameExecPath");
    if (execInput) {
        execInput.placeholder = platform === "pc"
            ? "如 D:\\Games\\ZenlessZoneZero\\ZenlessZoneZero.exe"
            : "如 D:\\Icons\\fgo.ico 或桌面快捷方式 (.lnk / .exe)";
    }
    const iconHint = document.getElementById("modalGameIconHint");
    if (iconHint) {
        iconHint.textContent = platform === "pc"
            ? "填入 .exe / .lnk / .ico 路径后自动读取图标并作为 PC 启动入口"
            : "模拟器游戏将优先通过下方「模拟器目录 + 实例索引 + Android 包名」启动，此处仅用于读取游戏图标";
    }
}

export async function scanEmulatorPackagesForModal() {
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const emuIdx = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const adbAddr = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    const listBox = document.getElementById("modalGamePkgList");
    const btn = document.getElementById("btnScanEmuPkgs");

    if (!emuDir && !adbAddr) {
        showToast("请先填写模拟器目录或自定义 ADB 地址", "#f59e0b");
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = "扫描中..."; }
    try {
        const qs = new URLSearchParams({
            emu_dir: emuDir,
            index: String(emuIdx),
            adb_address: adbAddr,
        });
        const res = await apiCall(`/api/emulators/packages?${qs.toString()}`, "GET");
        if (!res.success) {
            showToast(res.error || "扫描包名失败", "#ef4444");
            if (listBox) listBox.style.display = "none";
            return;
        }
        const pkgs = res.packages || [];
        const fg = res.foreground || "";
        if (!listBox) return;

        if (pkgs.length === 0) {
            listBox.innerHTML = `<div class="emu-pkg-empty">未在模拟器 (${escapeHtml(res.adb_address || "")}) 中发现第三方应用包名</div>`;
            listBox.style.display = "block";
            return;
        }

        listBox.innerHTML = `
            <div class="emu-pkg-header">
                <span>选择要关联的游戏包 (${escapeHtml(res.adb_address || "")})</span>
                <button type="button" class="emu-pkg-close" onclick="document.getElementById('modalGamePkgList').style.display='none'">收起</button>
            </div>
            <div class="emu-pkg-list">
                ${pkgs.map(p => {
                    const isFg = fg && p === fg;
                    const badge = isFg
                        ? `<span class="emu-pkg-fg-badge"><span class="emu-pkg-fg-dot"></span>当前前台</span>`
                        : `<span class="emu-pkg-action">关联</span>`;
                    return `<button type="button" class="emu-pkg-item" onclick="selectScannedPackage('${encodeURIComponent(p)}')">
                        <span class="emu-pkg-name">${escapeHtml(p)}</span>
                        ${badge}
                    </button>`;
                }).join("")}
            </div>
        `;
        listBox.style.display = "block";
    } catch (e) {
        showToast("扫描包名异常: " + e.message, "#ef4444");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "扫描包名"; }
    }
}

export async function selectScannedPackage(rawPkg) {
    let pkg = rawPkg || "";
    try { pkg = decodeURIComponent(pkg); } catch {}
    const input = document.getElementById("modalGameAndroidPkg");
    if (input) input.value = pkg;
    const listBox = document.getElementById("modalGamePkgList");
    if (listBox) listBox.style.display = "none";
    showToast(`已关联游戏包名: ${pkg}`, "#10b981");

    // 静默从模拟器 APK 提取图标并持久化缓存，成功后刷新图标预览
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const emuIdx = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const adbAddr = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    try {
        const res = await apiCall("/api/emulators/extract-icon", "POST", {
            emu_dir: emuDir,
            index: emuIdx,
            adb_address: adbAddr,
            android_package: pkg,
        });
        if (res && res.success) {
            refreshModalGameIconPreview();
        } else {
            const hintEl = document.getElementById("modalGameIconHint");
            if (hintEl && res?.error) {
                hintEl.textContent = res.error;
                hintEl.style.color = "#f59e0b";
            }
        }
    } catch {
        refreshModalGameIconPreview();
    }
}

export async function confirmSaveGameModal() {
    const id = document.getElementById("modalGameId").value.trim();
    const name = document.getElementById("modalGameName").value.trim();
    if (!name) {
        showToast("游戏名称不能为空", "#ef4444");
        return;
    }
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const icon_key = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const game_exec_path = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emulator_dir = document.getElementById("modalGameEmuDir").value.trim();
    const emulator_index = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const android_package = (document.getElementById("modalGameAndroidPkg")?.value || "").trim();
    const adb_address = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    const procRaw = document.getElementById("modalGameProcesses").value.trim();
    const game_process_names = procRaw ? procRaw.split(/[,，\s]+/).filter(Boolean) : [];
    const existingGame = id ? (appState.config.games || []).find(g => g.id === id) : null;
    const process_policy = existingGame ? existingGame.process_policy : "standard";
    const policy_custom_config = existingGame ? (existingGame.policy_custom_config || {}) : {};

    const payload = {
        id: id || undefined,
        name: name,
        platform: platform,
        icon_key: icon_key,
        game_exec_path: game_exec_path,
        emulator_dir: emulator_dir,
        emulator_index: emulator_index,
        android_package: android_package,
        adb_address: adb_address,
        game_process_names: game_process_names,
        process_policy: process_policy,
        policy_custom_config: policy_custom_config
    };

    try {
        const res = await apiCall("/api/games", "POST", payload);
        if (res.success) {
            showToast("游戏条目保存成功", "#10b981");
            closeModal("gameModal");
            await refreshState();
        } else {
            showToast(res.error || "保存游戏条目失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function launchGameClient(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const label = game ? game.name : "游戏";
    showToast(`正在启动【${label}】...`, "#3b82f6");
    try {
        const res = await apiCall(`/api/games/${encodeURIComponent(gameId)}/launch`, "POST");
        if (res.success) {
            showToast(res.message || `已启动【${label}】`, res.already_running ? "#3b82f6" : "#10b981");
        } else {
            showToast(res.error || res.detail || `启动【${label}】失败`, "#ef4444");
        }
    } catch (e) {
        showToast(`启动【${label}】失败: ${e.message}`, "#ef4444");
    }
}

export async function deleteGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const childTools = (appState.config.tools || []).filter(t => t.game_id === gameId);
    let msg = `确定要删除游戏【${game.name}】吗？`;
    if (childTools.length > 0) {
        msg += ` 此游戏下还关联了 ${childTools.length} 个脚本工具，删除后这些脚本将移至未归类分组。`;
    }

    const ok = await showConfirmDialog({
        title: "删除游戏条目",
        message: msg,
        confirmText: "确认删除",
        isDanger: true
    });
    if (!ok) return;

    try {
        const res = await apiCall(`/api/games/${gameId}?delete_tools=false`, "DELETE");
        if (res.success) {
            showToast(`已删除游戏条目【${game.name}】`, "#10b981");
            if (uiState.currentActiveGameId === gameId) {
                const remaining = (appState.config.games || []).filter(g => g.id !== gameId);
                uiState.currentActiveGameId = remaining.length > 0 ? remaining[0].id : (childTools.length > 0 ? "uncategorized" : "");
                localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
            }
            await refreshState();
        } else {
            showToast(res.error || "删除失败", "#ef4444");
        }
    } catch (e) {
        showToast("删除操作失败: " + e.message, "#ef4444");
    }
}

export async function addToolToGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const gameName = game ? game.name : "";
    const newToolId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newToolId,
        name: `${gameName ? gameName.split(/[\s(]/)[0] : '游戏'}新脚本`,
        game_id: gameId,
        game_name: gameName,
        adapter_id: "generic",
        root_dir: "",
        cli_exec_path: "",
        cli_args: ""
    };

    try {
        const res = await apiCall("/api/tools", "POST", newTool);
        if (res.success) {
            showToast(`已在【${gameName || '该游戏'}】下添加新脚本`, "#10b981");
            await refreshState();
            setCollapsibleState(`tool_card_${newToolId}`, false);
            setCollapsibleState(`sub_tool_paths_${newToolId}`, false);
            document.getElementById(`tool_card_${newToolId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        } else {
            showToast(res.error || "添加脚本失败", "#ef4444");
        }
    } catch (e) {
        showToast("添加失败: " + e.message, "#ef4444");
    }
}


export async function refreshProcessStatus() {
    const container = document.getElementById("processListContainer");
    const summaryTag = document.getElementById("procSummaryTag");
    const badgeProcCount = document.getElementById("badgeProcCount");

    try {
        const res = await apiCall("/api/system/game-processes");
        uiState.lastProcessList = res;

        const data = res.data || res;
        uiState.toolPresence = data.tool_presence || {};
        syncToolCardsRunningState();

        const summary = data.summary || {};
        const activeCount = summary.total_running !== undefined ? summary.total_running : (res.active_count || 0);
        const totalMem = summary.total_memory_mb !== undefined ? summary.total_memory_mb : (res.total_memory_mb || 0);

        if (summaryTag) {
            summaryTag.textContent = `${activeCount} 运行 · ${totalMem} MB`;
            summaryTag.className = activeCount > 0 ? "tag tag-active" : "tag";
        }
        if (badgeProcCount) {
            badgeProcCount.textContent = activeCount;
            badgeProcCount.className = activeCount > 0 ? "nav-badge active-state" : "nav-badge";
        }

        if (!container) return;

        if (activeCount === 0) {
            container.innerHTML = `
            <div class="proc-empty-box">
                <div style="font-size:12.5px; font-weight:600; color:var(--text-secondary); margin-bottom:4px;">未检测到活跃的游戏或模拟器进程</div>
                <div style="font-size:11px; color:var(--text-secondary);">当模拟器（雷电/MuMu）、游戏客户端或脚本启动时，此处将实时展示 PID、内存及状态。</div>
            </div>`;
            return;
        }

        let html = "";

        const renderGroup = (title, list, typeClass) => {
            if (!list || list.length === 0) return "";
            return `
            <div style="margin-bottom:10px;">
                <div style="font-size:11px; font-weight:700; color:var(--text-secondary); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.5px;">
                    ${title} (${list.length})
                </div>
                <div style="display:flex; flex-direction:column; gap:5px;">
                    ${list.map(p => {
                        let subText = "";
                        if (p.is_adb) {
                            subText = `${p.name ? `<code>${escapeHtml(p.name)}</code> · ` : ""}Android PID: ${p.pid} · ADB ${escapeHtml(p.adb_address || '')}`;
                        } else {
                            const metaParts = [];
                            if (p.name) metaParts.push(`<code>${escapeHtml(p.name)}</code>`);
                            if (p.entry_label && p.entry_label.toLowerCase() !== (p.name || "").toLowerCase()) {
                                metaParts.push(`<code>${escapeHtml(p.entry_label)}</code>`);
                            }
                            if (Array.isArray(p.ports) && p.ports.length > 0) {
                                metaParts.push(p.ports.map(pt => `<code>:${escapeHtml(String(pt))}</code>`).join(" "));
                            }
                            metaParts.push(`PID: ${p.pid}`);
                            metaParts.push(`运行时长 ${escapeHtml(p.uptime_str || p.running_duration || '0m')}`);
                            subText = metaParts.join(" · ");
                        }
                        const dotCls = p.role === "web_service"
                            ? "is-service"
                            : (p.role === "task"
                                ? "is-task"
                                : (p.role === "gui"
                                    ? "is-gui"
                                    : (typeClass === "emu"
                                        ? "is-emu"
                                        : (typeClass === "game"
                                            ? "is-game"
                                            : (typeClass === "script" ? "is-script" : "is-other")))));
                        const memLabel = p.is_adb ? "ADB" : `${p.memory_mb || 0} MB`;
                        const killCall = p.is_adb
                            ? `killProcess(${p.pid}, '${encodeURIComponent(p.name || '')}', '${encodeURIComponent(p.adb_address || '')}', '${encodeURIComponent(p.android_package || '')}', '${encodeURIComponent(p.emu_dir || '')}')`
                            : `killProcess(${p.pid}, '${encodeURIComponent(p.name || '')}')`;
                        return `
                    <div class="proc-row">
                        <div class="proc-left">
                            <span class="proc-dot ${dotCls}"></span>
                            <div>
                                <div class="proc-name" title="${escapeHtml(p.name || p.display_name || '')}">${escapeHtml(p.display_name || p.name)}</div>
                                <div class="proc-sub">${subText}</div>
                            </div>
                        </div>
                        <div class="proc-right">
                            <span class="proc-mem-badge">${memLabel}</span>
                            <button class="btn btn-sm btn-danger proc-kill-btn" onclick="${killCall}" title="${p.is_adb ? '通过 ADB 仅关闭模拟器内游戏' : '强制终止此进程'}">终止</button>
                        </div>
                    </div>`;
                    }).join("")}
                </div>
            </div>`;
        };

        html += renderGroup("模拟器核心进程", data.emulators, "emu");
        html += renderGroup("游戏客户端进程", data.games, "game");
        html += renderGroup("自动化脚本与引擎", data.tools || data.scripts, "script");
        if (data.others && data.others.length > 0) {
            html += renderGroup("相关联进程", data.others, "other");
        }

        container.innerHTML = html;
    } catch (e) {
        if (container) {
            container.innerHTML = `<div style="font-size:11.5px; color:var(--c-danger); padding:8px;">获取进程状态失败: ${escapeHtml(e.message)}</div>`;
        }
    }
}

export async function killProcess(pid, rawName, rawAdbAddr = "", rawAndroidPkg = "", rawEmuDir = "") {
    const safeDecode = (v) => {
        if (!v) return "";
        try { return decodeURIComponent(v); } catch { return v; }
    };
    const name = safeDecode(rawName);
    const adb_address = safeDecode(rawAdbAddr);
    const android_package = safeDecode(rawAndroidPkg);
    const emu_dir = safeDecode(rawEmuDir);
    const isAdb = Boolean(adb_address && android_package);

    const ok = await showConfirmDialog({
        title: isAdb ? "终止模拟器内游戏" : "强制终止进程",
        message: isAdb
            ? `确定要通过 ADB 结束模拟器内的游戏 [${android_package}] (${adb_address}) 吗？模拟器本身将继续保持运行。`
            : `确定要强制结束进程 [${name}] (PID: ${pid}) 吗？若为游戏或模拟器，可能会导致当前运行中的任务中断。`,
        confirmText: isAdb ? "关闭游戏" : "强制终止",
        isDanger: true
    });
    if (!ok) return;

    try {
        const payload = isAdb
            ? { pid, name, adb_address, android_package, emu_dir }
            : { pid, name };
        const res = await apiCall("/api/system/kill-process", "POST", payload);
        if (res.success) {
            showToast(res.message || `已成功终止进程 [${name}]`, "#10b981");
            refreshProcessStatus();
        } else {
            showToast(res.error || "终止进程失败", "#ef4444");
        }
    } catch (e) {
        showToast("终止操作失败: " + e.message, "#ef4444");
    }
}

export async function killAllGamesDialog() {
    const ok = await showConfirmDialog({
        title: "清理全部游戏与模拟器进程",
        message: "确定要强制终止所有检测到的模拟器（雷电/MuMu等）、游戏客户端及脚本残留进程吗？此操作将立即释放系统内存，通常用于紧急清理卡死残留。",
        confirmText: "一键清理",
        isDanger: true
    });
    if (!ok) return;

    try {
        const res = await apiCall("/api/system/kill-all-games", "POST", {});
        if (res.success) {
            showToast(res.message || "已清理残留进程", "#10b981");
            refreshProcessStatus();
            refreshState();
        } else {
            showToast(res.error || "清理失败", "#ef4444");
        }
    } catch (e) {
        showToast("清理操作失败: " + e.message, "#ef4444");
    }
}


export async function launchToolGuiOnly(toolId) {
    try {
        const res = await apiCall(`/api/tools/${toolId}/launch-gui`, "POST");
        if (res.success) {
            showToast(res.message, "#10b981");
            setTimeout(() => refreshProcessStatus(), 600);
        } else {
            showToast(res.error || "启动客户端失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动客户端异常: " + e.message, "#ef4444");
    }
}

const pendingToolActions = new Set();

export async function runSingleTool(toolId, useGui = false, dryRun = false) {
    if (pendingToolActions.has(toolId)) return;
    pendingToolActions.add(toolId);
    try {
        if (appState.config.settings?.auto_clear_logs_on_run) {
            await clearTerminalLogs();
        }
        const res = await apiCall(`/api/tools/${toolId}/run`, "POST", {
            override_args: "",
            use_gui: useGui,
            dry_run: dryRun
        });
        if (res.success) {
            showToast(res.message, "#10b981");
            focusRightSection("terminal");
            refreshState();
        } else {
            showToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showToast(e.message, "#ef4444");
    } finally {
        pendingToolActions.delete(toolId);
    }
}

export async function stopSingleTool(toolId) {
    if (pendingToolActions.has(toolId)) return;
    pendingToolActions.add(toolId);
    try {
        showToast("正在强制终止脚本与关联游戏进程...", "#f59e0b");
        const res = await apiCall(`/api/tools/${toolId}/stop`, "POST");
        showToast(res.message || "已全面终止脚本与关联游戏进程", "#ef4444");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    } finally {
        pendingToolActions.delete(toolId);
    }
}

export async function deleteTool(toolId) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const toolName = tool ? tool.name : "该工具";
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "移除工具",
            message: `确定要从控制台移除 [${toolName}] 吗？(不影响硬盘文件)`,
            confirmText: "确认移除",
            isDanger: true
        });
        if (!ok) return;
    }
    try {
        await apiCall(`/api/tools/${toolId}`, "DELETE");
        showToast(`已移除 [${toolName}]`, "#10b981");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}


export function generateCloneToolName(rawName, existingNames) {
    const trimmed = (rawName || "新脚本").trim();
    // 智能识别并递增命名，如 脚本 -> 脚本 (流程 2)；脚本 (流程 2) -> 脚本 (流程 3)
    const match = trimmed.match(/^(.*?)(?:\s*\((流程|副本)(?:\s*(\d+))?\))?$/);
    const coreName = (match && match[1]) ? match[1].trim() : trimmed;
    const kind = (match && match[2]) ? match[2] : "流程";
    let startIdx = (match && match[3]) ? parseInt(match[3], 10) + 1 : 2;

    let candidate = `${coreName} (${kind} ${startIdx})`;
    while (existingNames.has(candidate)) {
        startIdx++;
        candidate = `${coreName} (${kind} ${startIdx})`;
    }
    return candidate;
}

export async function cloneToolConfig(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) {
        showToast("未找到原脚本配置", "#ef4444");
        return;
    }

    // 优先从卡片当前实际编辑的表单中提取最新参数配置，未保存修改也可直接带入副本
    const sourceData = (typeof buildToolPayloadFromCard === "function" ? buildToolPayloadFromCard(toolId) : null) || JSON.parse(JSON.stringify(existing));
    const newTool = JSON.parse(JSON.stringify(sourceData));

    // 生成唯一的新ID（保留原ID前缀，便于语义识别）
    const baseId = (sourceData.id || "tool").replace(/_copy(_\d+)?$/, "");
    const existingIds = new Set((appState.config.tools || []).map(t => t.id));
    let newId = `${baseId}_copy`;
    let idIdx = 2;
    while (existingIds.has(newId)) {
        newId = `${baseId}_copy_${idIdx}`;
        idIdx++;
    }
    newTool.id = newId;

    // 生成递增流程名称
    const existingNames = new Set((appState.config.tools || []).map(t => t.name));
    newTool.name = generateCloneToolName(sourceData.name || "未命名脚本", existingNames);

    // 重置运行时状态元数据
    newTool.last_status = "idle";
    newTool.last_run_time = null;

    try {
        await apiCall("/api/tools", "POST", newTool);
        showToast(`已成功复制脚本流程 [${newTool.name}]`, "#10b981");

        // 默认展开新卡片，方便立刻微调不同流程参数
        collapseMemory[`tool_card_${newTool.id}`] = false;

        // 若原脚本归属于某个游戏，确保当前激活该游戏标签页
        if (newTool.game_id) {
            uiState.currentActiveGameId = newTool.game_id;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }

        await refreshState();

        // 视图平滑滚动并高亮闪烁新卡片
        setTimeout(() => {
            const cardEl = document.getElementById(`tool_card_${newTool.id}`);
            if (cardEl) {
                cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
                cardEl.style.transition = "box-shadow 0.35s ease, border-color 0.35s ease";
                cardEl.style.borderColor = "#10b981";
                cardEl.style.boxShadow = "0 0 18px rgba(16, 185, 129, 0.45)";
                setTimeout(() => {
                    cardEl.style.borderColor = "";
                    cardEl.style.boxShadow = "";
                }, 1600);
            }
        }, 150);
    } catch (e) {
        showToast("复制脚本失败: " + e.message, "#ef4444");
    }
}

export function showToolContextMenu(event, toolId) {
    const target = event.target;
    // 允许在卡片内部的输入框、文本域内使用浏览器原生的剪贴板菜单
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();

    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    if (!tool) return;

    let menuEl = document.getElementById("gabContextMenu");
    if (!menuEl) {
        menuEl = document.createElement("div");
        menuEl.id = "gabContextMenu";
        menuEl.className = "gab-context-menu";
        document.body.appendChild(menuEl);

        document.addEventListener("pointerdown", (e) => {
            if (uiState.activeContextMenuToolId && menuEl && !menuEl.contains(e.target)) {
                closeContextMenu();
            }
        });
        window.addEventListener("scroll", () => closeContextMenu(), true);
        window.addEventListener("resize", () => closeContextMenu());
        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape") closeContextMenu();
        });
    }

    uiState.activeContextMenuToolId = toolId;
    const runningMap = appState.running_tools || {};
    const presence = (uiState.toolPresence || {})[tool.id] || null;
    const rt = resolveToolCardRuntimeState(runningMap[tool.id] || null, presence);

    menuEl.innerHTML = `
        <div class="gab-context-menu-header">
            <div class="gab-context-menu-title">
                ${ICONS.window}
                <span>${escapeHtml(tool.name)}</span>
            </div>
            <div class="gab-context-menu-sub">快捷操作菜单</div>
        </div>
        <button type="button" class="gab-context-menu-item highlight" onclick="closeContextMenu(); cloneToolConfig('${tool.id}')">
            ${ICONS.copy}
            <span>复制脚本流程 (生成副本)</span>
        </button>
        <div class="gab-context-menu-divider"></div>
        ${!rt.isTaskRunning ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, false)">
                ${ICONS.play}
                <span>运行脚本</span>
            </button>
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, true)">
                ${ICONS.flask}
                <span>模拟演练</span>
            </button>
        ` : `
            <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); stopSingleTool('${tool.id}')">
                ${ICONS.stop}
                <span>终止运行</span>
            </button>
        `}
        <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); launchToolGuiOnly('${tool.id}')">
            ${ICONS.window}
            <span>${rt.isGuiRunning ? '客户端 (GUI 运行中)' : '启动客户端 (GUI)'}</span>
        </button>
        <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openAdapterSettings('${tool.id}')">
            ${ICONS.sliders}
            <span>适配器设置</span>
        </button>
        ${(tool.web_ui_url || "").trim() ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openToolWebUiInGab('${tool.id}')">
                ${ICONS.externalLink}
                <span>${rt.isWebRunning ? '打开 WebUI 接管面板' : '拉起并接管 WebUI'}</span>
            </button>
            ${rt.isWebRunning ? `
                <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); stopToolWebServiceFromWebui('${tool.id}')">
                    ${ICONS.stop}
                    <span>停止 Web 服务</span>
                </button>
            ` : ""}
        ` : ""}
        <div class="gab-context-menu-divider"></div>
        <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); deleteTool('${tool.id}')">
            ${ICONS.trash}
            <span>移除脚本</span>
        </button>
    `;

    menuEl.classList.add("open");

    // 计算菜单位置，做全屏安全边界防溢出
    const menuWidth = 210;
    const menuHeight = menuEl.offsetHeight || 230;
    let posX = event.clientX;
    let posY = event.clientY;

    if (posX + menuWidth > window.innerWidth - 10) {
        posX = Math.max(10, window.innerWidth - menuWidth - 10);
    }
    if (posY + menuHeight > window.innerHeight - 10) {
        posY = Math.max(10, window.innerHeight - menuHeight - 10);
    }

    menuEl.style.left = `${posX}px`;
    menuEl.style.top = `${posY}px`;
}

export function closeContextMenu() {
    const menuEl = document.getElementById("gabContextMenu");
    if (menuEl) {
        menuEl.classList.remove("open");
    }
    uiState.activeContextMenuToolId = null;
}

// -------------------------------------------------------------------------
// 脚本库管理：导入、就地新建、整卡配置保存与路径探测
// -------------------------------------------------------------------------
export async function quickImportByDialog() {
    try {
        showToast("请在弹出的窗口中选择工具根目录...", "#3b82f6");
        const pick = await apiCall("/api/dialog/pick", "POST", { mode: "folder", initial_dir: "" });
        if (!pick.success || !pick.path) return;

        const info = await apiCall("/api/tools/inspect", "POST", { path: pick.path });
        if (!info.valid) {
            showToast(info.error || "目录无效，未能识别自动化工具", "#ef4444");
            return;
        }

        const newId = "tool_" + Math.random().toString(36).substring(2, 8);
        const newTool = {
            id: newId,
            root_dir: info.root_dir || pick.path,
            name: info.name || "新脚本工具",
            game_name: info.game_name || "未知游戏",
            adapter_id: info.adapter_id || "generic",
            cli_exec_path: info.cli_exec_path || "",
            cli_args: info.cli_args || "",
            gui_exec_path: info.gui_exec_path || "",
            gui_args: info.gui_args || "",
            external_log_path: info.external_log_path || "",
            web_ui_url: info.web_ui_url || "",
            emulator_dir: info.emulator_dir || appState.config.settings?.default_emulator_dir || "",
            auto_start_emulator: true,
            close_emulator_after: true,
            update: {
                method: info.update_method || "github_release",
                github_repo: info.github_repo || "",
                current_version: info.current_version || "未知",
                latest_version: "未知",
                auto_check: true,
                auto_apply: false
            },
            watchdog: {
                enabled: true,
                max_duration_minutes: 45,
                log_idle_minutes: 10,
                min_runtime_seconds: 5,
                on_stuck_policy: "terminate_and_next",
                max_retries: 1,
                kill_game_on_stuck: true,
                game_process_names: []
            }
        };

        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 默认展开
        showToast(`已纳管工具: ${newTool.name}`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("目录导入异常: " + e.message, "#ef4444");
    }
}

export async function addNewToolCard() {
    const newId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newId,
        name: "新建脚本",
        game_name: "",
        adapter_id: "generic",
        root_dir: "",
        cli_exec_path: "",
        cli_args: "",
        gui_exec_path: "",
        emulator_dir: appState.config.settings?.default_emulator_dir || "",
        auto_start_emulator: true,
        close_emulator_after: true,
        external_log_path: "",
        web_ui_url: "",
        update: {
            method: "github_release",
            github_repo: "",
            current_version: "未知",
            latest_version: "未知",
            auto_check: true,
            auto_apply: false
        },
        watchdog: {
            enabled: true,
            max_duration_minutes: 45,
            log_idle_minutes: 10,
            min_runtime_seconds: 5,
            on_stuck_policy: "terminate_and_next",
            max_retries: 1,
            kill_game_on_stuck: true,
            game_process_names: []
        }
    };

    try {
        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 展开卡片
        showToast("已创建工具卡片，请配置路径与参数", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("新增失败: " + e.message, "#ef4444");
    }
}

export function buildToolPayloadFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return null;

    const payload = JSON.parse(JSON.stringify(existing));

    // 1. 运行参数与启动配置 (起停生命周期已交由所属游戏标签页统一管控)
    const cliArgsEl = document.getElementById(`tool_cli_args_${toolId}`);
    if (cliArgsEl) payload.cli_args = cliArgsEl.value.trim();

    const emuIdxOverrideEl = document.getElementById(`tool_emu_idx_override_${toolId}`);
    if (emuIdxOverrideEl) {
        const rawIdx = emuIdxOverrideEl.value.trim();
        payload.emulator_index_override = rawIdx === "" ? null : (parseInt(rawIdx, 10) || 0);
    }

    // 2. 脚本防卡死与自愈策略 (Watchdog)
    const wdEnabledEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    if (wdEnabledEl) {
        if (!payload.watchdog) payload.watchdog = {};
        payload.watchdog.enabled = wdEnabledEl.checked;
        payload.watchdog.max_duration_minutes = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
        payload.watchdog.log_idle_minutes = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
        payload.watchdog.min_runtime_seconds = parseInt(document.getElementById(`tool_wd_min_rt_${toolId}`)?.value || "5", 10);
        payload.watchdog.max_retries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "1", 10);
        payload.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
        payload.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
        payload.watchdog.monitor_game_process = document.getElementById(`tool_wd_mon_game_${toolId}`)?.checked ?? true;
        payload.watchdog.enable_log_events = document.getElementById(`tool_wd_log_ev_${toolId}`)?.checked ?? true;
        payload.watchdog.block_action_mode = document.getElementById(`group_wd_block_mode_${toolId}`)?.getAttribute("data-val") || "soft_alert";
        payload.watchdog.game_restart_grace_seconds = parseInt(document.getElementById(`tool_wd_restart_grace_${toolId}`)?.value || "90", 10);
        payload.watchdog.resident_mode = document.getElementById(`tool_wd_resident_${toolId}`)?.checked ?? false;
        payload.watchdog.treat_game_exit_as_done = document.getElementById(`tool_wd_game_exit_done_${toolId}`)?.checked ?? false;
        const kwsRaw = document.getElementById(`tool_wd_blocked_kws_${toolId}`)?.value.trim() || "";
        payload.watchdog.log_blocked_keywords = kwsRaw ? kwsRaw.split(/[,，]+/).map(x => x.trim()).filter(Boolean) : [];
    }

    // 3. 程序与文件路径绑定
    const rootDirEl = document.getElementById(`tool_root_dir_${toolId}`);
    if (rootDirEl) payload.root_dir = rootDirEl.value.trim();

    const cliPathEl = document.getElementById(`tool_cli_path_${toolId}`);
    if (cliPathEl) payload.cli_exec_path = cliPathEl.value.trim();

    const guiPathEl = document.getElementById(`tool_gui_path_${toolId}`);
    if (guiPathEl) payload.gui_exec_path = guiPathEl.value.trim();

    const extLogEl = document.getElementById(`tool_ext_log_${toolId}`);
    if (extLogEl) payload.external_log_path = extLogEl.value.trim();

    // 4. 高级属性与项目元数据
    const nameEl = document.getElementById(`tool_name_${toolId}`);
    if (nameEl) payload.name = nameEl.value.trim() || payload.name;

    if (document.getElementById(`tool_game_id_${toolId}`)) {
        payload.game_id = getGabSelectVal(`tool_game_id_${toolId}`);
        const matchedGame = (appState.config.games || []).find(g => g.id === payload.game_id);
        payload.game_name = matchedGame ? matchedGame.name : (payload.game_id || "");
    }

    const repoEl = document.getElementById(`tool_repo_${toolId}`);
    if (repoEl) {
        if (!payload.update) payload.update = {};
        payload.update.github_repo = repoEl.value.trim();
    }

    const webUrlEl = document.getElementById(`tool_web_url_${toolId}`);
    if (webUrlEl) payload.web_ui_url = webUrlEl.value.trim();

    return payload;
}

export async function onToolGameChange(toolId, newGameId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return;
    const oldGameId = existing.game_id;
    existing.game_id = newGameId;
    const matchedGame = (appState.config.games || []).find(g => g.id === newGameId);
    existing.game_name = matchedGame ? matchedGame.name : (newGameId || "");

    try {
        await apiCall("/api/tools", "POST", existing);
        showToast(`已将脚本 [${existing.name}] 变更至【${existing.game_name || "未归类"}】`, "#10b981");
        if (newGameId) {
            uiState.currentActiveGameId = newGameId;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else if (oldGameId) {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }
        await refreshState();
    } catch (e) {
        showToast("更改所属游戏失败: " + e.message, "#ef4444");
    }
}

export async function saveToolConfigFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    const payload = buildToolPayloadFromCard(toolId);
    if (!existing || !payload) {
        showToast("未找到该工具配置项", "#ef4444");
        return;
    }

    try {
        await apiCall("/api/tools", "POST", payload);
        showToast(`已保存 [${payload.name}] 配置`, "#10b981");
        // 若更改了所属游戏，自动切换到目标游戏标签页，让用户直观看到移动后的脚本
        if (payload.game_id && payload.game_id !== existing.game_id) {
            uiState.currentActiveGameId = payload.game_id;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else if (!payload.game_id && existing.game_id) {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}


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
    const container = document.getElementById(`tool_cli_checklist_${tool.id}`);
    const presetsEl = document.getElementById(`tool_cli_presets_${tool.id}`);
    if (!container) return;

    const cacheKey = `${tool.id}_${tool.cli_exec_path || ''}_${tool.adapter_id || ''}_${tool.root_dir || ''}`;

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
                    run_probe: false
                });
                const options = res.options || [];
                if (options.length === 0) {
                    if (presetsEl) presetsEl.innerHTML = "";
                    container.innerHTML = `
                        <div style="color:var(--text-secondary); font-size:11.5px; padding:6px 2px; display:flex; align-items:center; justify-content:space-between;">
                            <span>未缓存参数对照表，可点击右侧「探测」</span>
                            <button type="button" class="btn btn-sm" style="font-size:11px; padding:2px 8px;" onclick="refreshCliOptionsForTool('${tool.id}')">探测参数</button>
                        </div>
                    `;
                    return;
                }
            } else {
                // 用户显式点击了「刷新」或「保存并探测」
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: true
                });
                saveCliInspectionToStorage(cacheKey, res);
            }
        }

        if (presetsEl) {
            const presets = res.presets || [];
            presetsEl.innerHTML = presets.map(p => `
                <button type="button" class="btn btn-sm" style="font-size:10.5px; padding:1px 7px; height:22px; background:var(--bg-card); border:1px solid var(--border-subtle);" title="${escapeHtml(p.desc || '')}" onclick="applyPresetToInput('tool_cli_args_${tool.id}', '${escapeHtml(p.args)}', '${escapeHtml(p.name)}'); syncCheckboxesFromInput('${tool.id}');">
                    <span style="color:var(--accent-color); font-weight:700;">+</span> <span>${escapeHtml(p.name)}</span>
                </button>
            `).join("");
        }
        const options = res.options || [];
        if (options.length === 0) {
            if (res.raw_help) {
                container.innerHTML = `<pre style="font-size:11px; color:var(--text-secondary); margin:0; white-space:pre-wrap; max-height:120px;">${escapeHtml(res.raw_help)}</pre>`;
            } else {
                container.innerHTML = `<div style="color:var(--text-secondary); font-size:11.5px; padding:4px 0;">该程序无需额外命令行参数或为纯图形客户端。</div>`;
            }
            return;
        }

        const currentArgs = (document.getElementById(`tool_cli_args_${tool.id}`)?.value || tool.cli_args || "");
        container.innerHTML = options.map(opt => {
            const aliasList = [opt.flag, opt.short, opt.long].filter(Boolean);
            const flagsStr = aliasList.join(",");
            const defaultFlag = opt.long || opt.flag || opt.short || "";
            const isChecked = isFlagPresentInArgs(currentArgs, flagsStr);
            const recTag = opt.recommended ? `<span class="tag tag-active" style="padding:1px 4px; font-size:10px; margin-left:4px;">推荐</span>` : "";
            return `
            <label class="cli-option-check-item">
                <input type="checkbox" data-flags="${escapeHtml(flagsStr)}" data-default="${escapeHtml(defaultFlag)}" ${isChecked ? 'checked' : ''} onchange="toggleArgFlag('${tool.id}', '${escapeHtml(flagsStr)}', '${escapeHtml(defaultFlag)}', this.checked)">
                <span class="cli-option-code">${escapeHtml(opt.display || defaultFlag)}${recTag}</span>
                <span class="cli-option-desc">${escapeHtml(opt.desc || "")}</span>
            </label>`;
        }).join("");
    } catch (e) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:11.5px; padding:4px 0;">获取参数对照表异常: ${escapeHtml(e.message)}</div>`;
    }
}

export async function refreshCliOptionsForTool(toolId, overrideAdapterId = null) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const cliPath = document.getElementById(`tool_cli_path_${toolId}`)?.value || (tool && tool.cli_exec_path) || "";
    const adapterId = overrideAdapterId || (tool && tool.adapter_id) || "generic";
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value || (tool && tool.root_dir) || "";
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (container) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:11px; padding:6px;">正在探测可用参数 (可能短暂拉起探测进程)...</div>`;
    }
    await initCliChecklistForTool({ id: toolId, cli_exec_path: cliPath, adapter_id: adapterId, root_dir: rootDir, cli_args: document.getElementById(`tool_cli_args_${toolId}`)?.value || "" }, true, true);
    showToast("参数对照表探测完成并已缓存", "#10b981");
}

export function applyPresetToInput(inputId, argsVal, presetName) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = argsVal;
    showToast(`已应用参数预设: ${presetName}`, "#10b981");
}

export function renderCliOptionsForContainer(presetsElId, optionsElId, inputElId, res) {
    const presetsEl = document.getElementById(presetsElId);
    const optionsEl = document.getElementById(optionsElId);
    const presets = res?.presets || [];
    const options = res?.options || [];

    if (presetsEl) {
        presetsEl.innerHTML = presets.map(p => `
            <button type="button" class="btn btn-sm add-step-preset-btn" title="${escapeHtml(p.desc || '')}" onclick="applyPresetToInput('${escapeHtml(inputElId)}', '${escapeHtml(p.args || '')}', '${escapeHtml(p.name || '')}')">
                <span>+ ${escapeHtml(p.name || '')}</span>
            </button>
        `).join("");
    }

    if (optionsEl) {
        if (options.length === 0) {
            optionsEl.innerHTML = `<div class="add-step-empty-hint">暂无预声明 CLI 参数对照项，可直接手动输入。</div>`;
            return;
        }
        optionsEl.innerHTML = options.map(opt => {
            const flag = opt.long || opt.flag || opt.short || "";
            return `
            <div class="add-step-opt-item" onclick="applyPresetToInput('${escapeHtml(inputElId)}', '${escapeHtml(flag)}', '${escapeHtml(opt.display || flag)}')">
                <span class="add-step-opt-code">${escapeHtml(opt.display || flag)}</span>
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
    const rootDirInput = document.getElementById("modalAdapterRootDir");
    const rootDir = (rootDirInput ? rootDirInput.value : payload.root_dir || "").trim();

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
            showToast(`已切换为 [${getAdapterDisplayName(chosenVal)}]（未设置根目录，暂未探测路径）`, "#10b981");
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

        if (!payload.update) payload.update = {};
        if (info.github_repo) payload.update.github_repo = info.github_repo;
        if (info.update_method) payload.update.method = info.update_method;
        if (info.current_version && info.current_version !== "未知") {
            payload.update.current_version = info.current_version;
        }

        if (info.cli_options || info.cli_presets) {
            const newKey = `${toolId}_${payload.cli_exec_path || ''}_${payload.adapter_id || ''}_${payload.root_dir || ''}`;
            if (typeof saveCliInspectionToStorage === "function") {
                saveCliInspectionToStorage(newKey, {
                    success: true,
                    presets: info.cli_presets || [],
                    options: info.cli_options || [],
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

    body.innerHTML = `
    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:12px; display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); min-width:84px;">绑定适配器</div>
            <div style="flex:1; min-width:220px;">
                ${renderGabSelectHtml("modalToolAdapterSelect", adapterOptions, toolAdapterId, (val) => previewSelectedAdapterInModal(val), "width:100%;", "compact")}
            </div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); min-width:84px;">探测根目录</div>
            <div class="input-group" style="flex:1; min-width:220px;">
                <input id="modalAdapterRootDir" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(cardRootDir)}" placeholder="如 D:\\Tools\\MyScript（保存选择后将立即触发探测）">
                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('modalAdapterRootDir')" title="浏览目录">${ICONS.folder}</button>
            </div>
        </div>
    </div>

    <div id="modalAdapterContractBox" style="margin-bottom:14px;">
        <div style="padding:20px; text-align:center; color:var(--text-secondary);">正在读取适配器信息...</div>
    </div>

    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <button class="btn" onclick="const sel = getGabSelectVal('modalToolAdapterSelect'); const targetId = (!sel || sel === '__auto__') ? '${escapeHtml(toolAdapterId)}' : sel; closeModal('adapterModal'); openAdapterCenterModal(targetId);">前往适配器中心编辑</button>
        <div style="display:flex; gap:8px;">
            <button class="btn" onclick="closeModal('adapterModal')">取消</button>
            <button class="btn btn-primary" onclick="applyAdapterSelectionFromModal('${escapeHtml(toolId)}')">${ICONS.save}<span>保存并探测</span></button>
        </div>
    </div>`;

    modal.classList.add("open");
    await previewSelectedAdapterInModal(toolAdapterId);
}

export function buildToolGithubVersionUrl(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const repoInput = document.getElementById(`tool_repo_${toolId}`);
    let repoRaw = (repoInput ? repoInput.value : (tool?.update?.github_repo || "")).trim();
    if (!repoRaw) return "";

    repoRaw = repoRaw
        .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
        .replace(/\.git$/i, "")
        .replace(/^\/+|\/+$/g, "");
    const repoParts = repoRaw.split("/").filter(Boolean);
    if (repoParts.length < 2) return "";
    const ownerRepo = `${repoParts[0]}/${repoParts[1]}`;
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(ownerRepo)) return "";

    const latestVer = (tool?.update?.latest_version || "").trim();
    if (!latestVer || latestVer === "未检测" || latestVer === "未知") {
        return `https://github.com/${ownerRepo}/releases`;
    }
    if (latestVer.startsWith("git@")) {
        const sha = latestVer.slice(4).split(/\s+/)[0].trim();
        if (/^[0-9a-fA-F]{7,40}$/.test(sha)) {
            return `https://github.com/${ownerRepo}/commit/${sha}`;
        }
        return `https://github.com/${ownerRepo}/commits`;
    }
    return `https://github.com/${ownerRepo}/releases/tag/${encodeURIComponent(latestVer)}`;
}

export async function openToolGithubVersion(toolId) {
    const url = buildToolGithubVersionUrl(toolId);
    if (!url) {
        showToast("请先在「基础属性」中填写有效的 GitHub 仓库 (owner/repo)", "#f59e0b");
        return;
    }

    const isLocalHost = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(window.location.hostname);
    if (!isLocalHost) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
    }

    try {
        await apiCall("/api/system/open-url", "POST", { url });
    } catch (e) {
        showToast("打开浏览器失败: " + e.message, "#ef4444");
    }
}
