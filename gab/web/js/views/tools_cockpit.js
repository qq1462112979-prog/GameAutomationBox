import { appState, uiState, isCollapsed, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { buildGameIconUrl } from "../shared/formatters.js";
import { mountGabSelect } from "../ui/select.js";
import { closeOtherFloatingMenus } from "../ui/portal_utils.js";
import { ICONS } from "../ui/icons.js";
import { renderHeaderAndBadges, renderLiveCockpit } from "./dashboard.js";
import { previewUiCustomizations } from "./settings_modals.js";
import { renderToolsGrid, syncToolsMasonryColumns } from "./game_workspace.js";
import { onGamePlatformChange } from "./game_modals.js";
import { animateTabEnter } from "../ui/motion.js";
import { buildWindowControlSummaryText, renderWindowControlPanelHtml } from "./game_window_panel.js";

export {
    processPollingTimer,
    isProcessPollingBusy,
    startProcessMonitorAutoPolling,
    refreshProcessStatus,
    killProcess,
    killAllGamesDialog,
} from "./process_monitor_ui.js";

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

    mountGabSelect("setCloseToTrayBehavior", [
        { value: "minimize_to_tray", label: "最小化到系统托盘" },
        { value: "ask", label: "每次关闭时询问" },
        { value: "exit", label: "直接彻底退出 GAB" }
    ], "minimize_to_tray");

    mountGabSelect("modalGamePlatform", [
        { value: "emulator", label: "安卓模拟器" },
        { value: "pc", label: "PC 客户端" }
    ], "emulator", () => onGamePlatformChange());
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

export { buildGameIconUrl };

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


export function togglePolicyDropdown(gameId, event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById(`policyDropdown_${gameId}`);
    if (!dropdown) return;
    const wasOpen = dropdown.classList.contains("open");
    closeOtherFloatingMenus("policy");
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (!wasOpen) {
        dropdown.classList.add("open");
    }
}

export function selectPolicyFromDropdown(gameId, policyKey) {
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (policyKey === "custom") {
        setCollapsibleState(`sub_game_rules_${gameId}`, false);
    }
    return switchGamePolicy(gameId, policyKey);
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
    window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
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

    return {
        policyKey: curPolicy,
        preStart: custom.pre_start_emulator !== undefined ? Boolean(custom.pre_start_emulator) : defPre,
        preKill: Boolean(custom.pre_kill_stale),
        preWait: custom.pre_wait_sec !== undefined ? custom.pre_wait_sec : 15,
        preCmd: custom.pre_launch_cmd || "",
        postSuccess: custom.post_on_success || defSuccess,
        postFail: custom.post_on_failure || defFail,
        postDelay: custom.post_delay_sec !== undefined ? custom.post_delay_sec : 3,
        procs: (custom.extra_kill_processes && custom.extra_kill_processes.length > 0)
            ? custom.extra_kill_processes
            : (game?.game_process_names || [])
    };
}

export function buildGameRulesSummaryMeta(game) {
    const curPolicy = game?.process_policy || "standard";
    const activePreset = POLICY_PRESET_ITEMS.find(p => p.key === curPolicy) || POLICY_PRESET_ITEMS[0];
    const meta = getEffectiveGamePolicyMeta(game);
    const successMap = { close_all: "成功全关", close_game_only: "仅关游戏", keep_alive: "保持运行" };
    const failMap = { kill_all: "失败全杀", keep_alive: "失败保持" };
    const preLabel = meta.preStart ? "拉起" : "不拉起";
    const succLabel = successMap[meta.postSuccess] || "全关";
    const failLabel = failMap[meta.postFail] || "全杀";
    return {
        activePreset,
        meta,
        badgeText: `${preLabel} · ${succLabel}`,
        summaryText: `策略: ${activePreset.name} (${preLabel} · ${succLabel} · ${failLabel})`,
    };
}

export function renderTriggerRulesSubHtml(game, rulesMeta) {
    const gid = escapeHtml(game.id);
    const rulesSubId = `sub_game_rules_${gid}`;
    const rulesCollapsed = isCollapsed(rulesSubId, true);
    const { activePreset, meta, badgeText } = rulesMeta;
    const curPolicy = game.process_policy || "standard";
    const procsStr = (meta.procs || []).join(", ");

    return `
    <div id="${rulesSubId}" class="collapsible-sub ${rulesCollapsed ? "is-collapsed" : ""}">
        <div class="collapsible-sub-header" onclick="toggleCollapsible('${rulesSubId}')">
            <div class="flex-row gap-sm">
                ${ICONS.chevron}
                ${ICONS.sliders}
                <span>游戏起停规则</span>
            </div>
            <div class="flex-row gap-sm">
                <span class="tag policy-tag" data-policy="${escapeHtml(activePreset.key)}">
                    <span class="policy-dot" data-policy="${escapeHtml(activePreset.key)}"></span>
                    ${escapeHtml(activePreset.name)}
                </span>
                <span class="tag">${escapeHtml(badgeText)}</span>
            </div>
        </div>

        <div class="collapsible-sub-body flex-col gap-25">
            <div class="env-section-card">
                <div class="policy-preset-bar">
                    <div class="policy-bar-left">
                        <span class="policy-bar-label">游戏环境策略:</span>
                        <div class="custom-policy-dropdown" id="policyDropdown_${gid}">
                            <div class="custom-dropdown-trigger" onclick="togglePolicyDropdown('${gid}', event)" title="选择游戏进程策略">
                                <div class="dropdown-trigger-content">
                                    <span class="policy-dot" data-policy="${escapeHtml(activePreset.key)}"></span>
                                    <span>${escapeHtml(activePreset.name)}</span>
                                    <span class="tag policy-tag" data-policy="${escapeHtml(activePreset.key)}">${escapeHtml(activePreset.tag)}</span>
                                </div>
                                <svg class="icon icon-sm dropdown-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
                            </div>
                            <div class="custom-dropdown-menu">
                                ${POLICY_PRESET_ITEMS.map(p => `
                                <div class="dropdown-menu-item ${p.key === curPolicy ? 'active' : ''}" onclick="selectPolicyFromDropdown('${gid}', '${p.key}')">
                                    <div class="dropdown-menu-item-top">
                                        <div class="flex-row gap-sm">
                                            <span class="policy-dot" data-policy="${escapeHtml(p.key)}"></span>
                                            <span class="dropdown-menu-item-name">${escapeHtml(p.name)}</span>
                                        </div>
                                        <span class="tag policy-tag" data-policy="${escapeHtml(p.key)}">${escapeHtml(p.tag)}</span>
                                    </div>
                                    <div class="dropdown-menu-item-desc">${escapeHtml(p.desc)}</div>
                                </div>`).join("")}
                            </div>
                        </div>
                        <span class="text-muted-sm">${escapeHtml(activePreset.desc)}</span>
                    </div>
                    <span class="text-sub-xs">仅管游戏/模拟器；脚本重试与看门狗在下方脚本卡配置</span>
                </div>
            </div>

            <div class="trigger-rules-grid">
                <div class="trigger-rule-box">
                    <div class="trigger-rule-box-title">
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                        <span>启动前 (Pre-Run)</span>
                    </div>
                    <div class="env-inline-checks">
                        <label class="check-row-sm">
                            <input type="checkbox" id="chk_pre_start_${gid}" ${meta.preStart ? 'checked' : ''}>
                            <span>拉起模拟器与游戏</span>
                        </label>
                        <label class="check-row-sm">
                            <input type="checkbox" id="chk_pre_kill_${gid}" ${meta.preKill ? 'checked' : ''}>
                            <span>启动前清理旧残留进程</span>
                        </label>
                    </div>
                    <div class="trigger-rule-item">
                        <label>就绪缓冲 (秒):</label>
                        <input type="number" id="input_pre_wait_${gid}" class="input input-sm" value="${meta.preWait}" min="3" max="180">
                    </div>
                    <div class="trigger-rule-item">
                        <label>前置命令 (可选):</label>
                        <input id="input_pre_cmd_${gid}" class="input input-sm" value="${escapeHtml(meta.preCmd)}" placeholder="如前置初始化命令">
                    </div>
                </div>

                <div class="trigger-rule-box">
                    <div class="trigger-rule-box-title">
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"></rect></svg>
                        <span>终态清理 (Post-Run)</span>
                    </div>

                    <div class="trigger-rule-item">
                        <label>最终成功:</label>
                        <div class="tactical-pill-group cols-3" id="group_post_success_${gid}" data-val="${meta.postSuccess}">
                            <button type="button" class="tactical-pill ${meta.postSuccess === 'close_all' ? 'active' : ''}" data-val="close_all" onclick="selectTacticalPill('group_post_success_${gid}', 'close_all')">全关</button>
                            <button type="button" class="tactical-pill ${meta.postSuccess === 'close_game_only' ? 'active' : ''}" data-val="close_game_only" onclick="selectTacticalPill('group_post_success_${gid}', 'close_game_only')">仅关游戏</button>
                            <button type="button" class="tactical-pill ${meta.postSuccess === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_success_${gid}', 'keep_alive')">保持运行</button>
                        </div>
                    </div>

                    <div class="env-split-fail-delay">
                        <div class="trigger-rule-item">
                            <label>最终失败 / 卡死 (重试耗尽后):</label>
                            <div class="tactical-pill-group" id="group_post_fail_${gid}" data-val="${meta.postFail}">
                                <button type="button" class="tactical-pill ${meta.postFail === 'kill_all' ? 'active' : ''}" data-val="kill_all" onclick="selectTacticalPill('group_post_fail_${gid}', 'kill_all')">全杀释放</button>
                                <button type="button" class="tactical-pill ${meta.postFail === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_fail_${gid}', 'keep_alive')">保持现场</button>
                            </div>
                        </div>
                        <div class="trigger-rule-item">
                            <label>关前等待 (秒):</label>
                            <input type="number" id="input_post_delay_${gid}" class="input input-sm" value="${meta.postDelay}" min="0" max="60">
                        </div>
                    </div>
                    <div class="trigger-rule-item">
                        <label>受控进程 (逗号分隔):</label>
                        <input id="input_post_procs_${gid}" class="input input-sm" value="${escapeHtml(procsStr)}" placeholder="如 dnplayer.exe, ZenlessZoneZero.exe">
                    </div>
                </div>
            </div>

            <div class="cockpit-foot-bar">
                <button class="btn btn-sm btn-primary" onclick="saveCustomTriggerRules('${gid}')">
                    ${ICONS.save}
                    <span>保存游戏规则</span>
                </button>
            </div>
        </div>
    </div>`;
}

export function renderGameEnvModulesHtml(game) {
    const gid = escapeHtml(game.id);
    const rulesMeta = buildGameRulesSummaryMeta(game);
    const winSummary = buildWindowControlSummaryText(game);
    const summaryParts = [rulesMeta.summaryText];
    if (winSummary) summaryParts.push(winSummary);

    return `
    <div class="policy-summary-strip game-env-summary-strip" id="game_env_summary_${gid}">
        <b>环境生效:</b>
        <span>${escapeHtml(summaryParts.join(" ｜ "))}</span>
    </div>
    <div class="game-env-sections">
        ${renderTriggerRulesSubHtml(game, rulesMeta)}
        ${renderWindowControlPanelHtml(game)}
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
        const preset = POLICY_PRESET_ITEMS.find(p => p.key === policyKey);
        showToast(`已切换为【${preset ? preset.name : policyKey}】`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("切换策略失败: " + e.message, "#ef4444");
    }
}


