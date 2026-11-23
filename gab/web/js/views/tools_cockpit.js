import { appState, uiState, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, resolveToolTakeoverMode } from "../core/utils.js";
import { mountGabSelect } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderHeaderAndBadges, renderLiveCockpit } from "./dashboard.js";
import { previewUiCustomizations } from "./settings_modals.js";
import { renderToolsGrid, syncToolsMasonryColumns } from "./game_workspace.js";
import { syncToolCardsRunningState } from "./tool_cards.js";
import { onGamePlatformChange } from "./game_modals.js";
import { animateDrawerToggle, animateTabEnter } from "../ui/motion.js";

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
    syncToolsMasonryColumns();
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
    const changed = uiState.currentActiveGameId !== gameId;
    uiState.currentActiveGameId = gameId;
    localStorage.setItem("gab_active_game_id", gameId);
    renderToolsGrid();
    if (changed) {
        animateTabEnter([
            document.getElementById("gameActiveBaseSettingsContainer"),
            document.getElementById("toolsGridContainer")
        ]);
    }
}

export function getGameFallbackIconHtml(game, isTab = false) {
    const cls = isTab ? "game-tab-fallback-icon" : "game-active-fallback-icon";
    return `<div class="${cls}">${ICONS.sliders}</div>`;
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

export function buildGameIconUrl(execPath, androidPkg, emuDir, size = 64) {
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
        const iconSize = isTab ? 32 : 64;
        const iconUrl = buildGameIconUrl(execPath, androidPkg, emuDir, iconSize);
        const safeId = escapeHtml(game?.id || "");
        return `<img class="${imgClass}" src="${iconUrl}" alt="${escapeHtml(game?.name || '')}" onerror="onGameExeIconError(this, '${safeId}', ${Boolean(isTab)})">`;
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
    const nextOpen = !uiState.triggerPanelOpenMap[gameId];
    uiState.triggerPanelOpenMap[gameId] = nextOpen;
    const panelEl = document.getElementById(`triggerRulesPanel_${gameId}`);
    const btnEl = document.getElementById(`triggerRulesBtn_${gameId}`);
    if (!panelEl) {
        renderToolsGrid();
        return;
    }
    animateDrawerToggle(panelEl, !nextOpen);
    if (btnEl) {
        btnEl.classList.toggle("btn-primary", nextOpen);
        const labelEl = btnEl.querySelector("span");
        if (labelEl) labelEl.textContent = nextOpen ? "收起规则" : "起停规则";
    }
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

let policyMenuListenerBound = false;

export function initToolsGlobalListeners() {
    if (policyMenuListenerBound) return;
    policyMenuListenerBound = true;
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".custom-policy-dropdown")) {
            document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
        }
    });
    if (typeof window.matchMedia === "function") {
        const mq = window.matchMedia("(max-width: 1120px)");
        const onBreak = () => syncToolsMasonryColumns();
        if (typeof mq.addEventListener === "function") {
            mq.addEventListener("change", onBreak);
        } else if (typeof mq.addListener === "function") {
            mq.addListener(onBreak);
        }
    }
}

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
                        <span class="policy-dot" data-policy="${escapeHtml(activePreset.key)}"></span>
                        <span>${escapeHtml(activePreset.name)}</span>
                        <span class="tag policy-tag" data-policy="${escapeHtml(activePreset.key)}">${escapeHtml(activePreset.tag)}</span>
                    </div>
                    <svg class="icon icon-sm dropdown-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </div>
                <div class="custom-dropdown-menu">
                    ${POLICY_PRESET_ITEMS.map(p => `
                    <div class="dropdown-menu-item ${p.key === curPolicy ? 'active' : ''}" onclick="selectPolicyFromDropdown('${game.id}', '${p.key}')">
                        <div class="dropdown-menu-item-top">
                            <div class="u-pc-8834a2">
                                <span class="policy-dot" data-policy="${escapeHtml(p.key)}"></span>
                                <span class="dropdown-menu-item-name">${escapeHtml(p.name)}</span>
                            </div>
                            <span class="tag policy-tag" data-policy="${escapeHtml(p.key)}">${escapeHtml(p.tag)}</span>
                        </div>
                        <div class="dropdown-menu-item-desc">${escapeHtml(p.desc)}</div>
                    </div>`).join("")}
                </div>
            </div>
            <span class="u-pc-31e7e3">${escapeHtml(activePreset.desc)}</span>
        </div>
        <div class="policy-bar-right">
            <button id="triggerRulesBtn_${game.id}" class="btn btn-sm ${isTriggerOpen ? 'btn-primary' : ''} u-pc-ac516c" onclick="toggleTriggerRulesPanel('${game.id}')" title="展开或编辑具体起停条件">
                ${ICONS.sliders}
                <span>${isTriggerOpen ? '收起规则' : '起停规则'}</span>
            </button>
        </div>
    </div>
    ${renderTriggerRulesPanelHtml(game, isTriggerOpen)}`;
}

export function renderTriggerRulesPanelHtml(game, isOpen = true) {
    const meta = getEffectiveGamePolicyMeta(game);
    const procsStr = (meta.procs || []).join(", ");

    return `
    <div id="triggerRulesPanel_${game.id}" class="trigger-rules-panel ${isOpen ? '' : 'u-hidden'}">
        <div class="u-pc-1abd3b">
            <div class="u-pc-4c3eeb">
                ${ICONS.sliders}
                <span>游戏起停规则</span>
            </div>
            <div class="u-pc-19b310">仅管游戏/模拟器；脚本重试与看门狗在下方脚本卡配置</div>
        </div>

        <div class="trigger-rules-grid">
            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>启动前 (Pre-Run)</span>
                </div>
                <div class="trigger-rule-item">
                    <label class="u-pc-487eae">
                        <input type="checkbox" id="chk_pre_start_${game.id}" ${meta.preStart ? 'checked' : ''}>
                        <span>拉起模拟器与游戏</span>
                    </label>
                </div>
                <div class="trigger-rule-item">
                    <label class="u-pc-487eae">
                        <input type="checkbox" id="chk_pre_kill_${game.id}" ${meta.preKill ? 'checked' : ''}>
                        <span>启动前清理旧残留进程</span>
                    </label>
                </div>
                <div class="trigger-rule-item u-pc-5d95e8">
                    <label>就绪缓冲(秒):</label>
                    <input type="number" id="input_pre_wait_${game.id}" class="input input-sm" value="${meta.preWait}" min="3" max="180">
                </div>
                <div class="trigger-rule-item">
                    <label>前置命令 (可选):</label>
                    <input id="input_pre_cmd_${game.id}" class="input u-pc-33acc0" value="${escapeHtml(meta.preCmd)}" placeholder="如前置初始化命令">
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

                <div class="trigger-rule-item u-pc-5d95e8">
                    <label>关前等待(秒):</label>
                    <input type="number" id="input_post_delay_${game.id}" class="input input-sm" value="${meta.postDelay}" min="0" max="60">
                </div>
                <div class="trigger-rule-item">
                    <label>受控进程 (逗号分隔):</label>
                    <input id="input_post_procs_${game.id}" class="input u-pc-33acc0" value="${escapeHtml(procsStr)}" placeholder="如 dnplayer.exe, ZenlessZoneZero.exe">
                </div>
            </div>
        </div>

        <div class="u-pc-1775ce">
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
                <div class="u-pc-1aef3b">未检测到活跃的游戏或模拟器进程</div>
                <div class="u-pc-19b310">当模拟器（雷电/MuMu）、游戏客户端或脚本启动时，此处将实时展示 PID、内存及状态。</div>
            </div>`;
            return;
        }

        let html = "";

        const renderGroup = (title, list, typeClass) => {
            if (!list || list.length === 0) return "";
            return `
            <div class="u-pc-c58d5b">
                <div class="u-pc-8c0694">
                    ${title} (${list.length})
                </div>
                <div class="u-pc-f652c6">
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
                        let takeoverBtnsHtml = "";
                        if (!p.is_adb && p.tool_id && typeClass === "script") {
                            const matchedTool = (appState.config?.tools || []).find(t => t.id === p.tool_id) || null;
                            const mode = matchedTool
                                ? resolveToolTakeoverMode(matchedTool)
                                : (p.role === "web_service" ? "webui" : (p.role === "gui" ? "native_window" : "none"));
                            const safeTid = escapeHtml(p.tool_id);
                            if (mode === "webui" && (p.role === "web_service" || (Array.isArray(p.ports) && p.ports.length > 0))) {
                                takeoverBtnsHtml = `<button class="btn btn-sm proc-takeover-btn" onclick="openToolWebUiInGab('${safeTid}', false)" title="在 GAB WebUI 面板中接管该服务">接管</button>`;
                            } else if (mode === "native_window" || (mode !== "none" && p.role === "gui")) {
                                takeoverBtnsHtml = `
                                    <button class="btn btn-sm proc-takeover-btn" onclick="takeoverToolNativeWindow('${safeTid}', 'focus', false)" title="恢复并前置唤起该客户端窗口">唤起</button>
                                    <button class="btn btn-sm proc-takeover-btn" onclick="takeoverToolNativeWindow('${safeTid}', 'minimize', false)" title="最小化该客户端窗口">最小化</button>
                                `;
                            }
                        }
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
                            ${takeoverBtnsHtml}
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
            container.innerHTML = `<div class="u-pc-853069">获取进程状态失败: ${escapeHtml(e.message)}</div>`;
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


