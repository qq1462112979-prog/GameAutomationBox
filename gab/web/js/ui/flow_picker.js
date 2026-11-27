// 一体化两段式嵌套选择器 (Game / 分类 -> Flow / 脚本流程)
import { appState } from "../core/state.js";
import {
    escapeHtml,
    getAdapterDisplayName,
    getExecutionModeMeta,
    getToolAvatarHtml,
    resolveToolExecutionMode,
} from "../core/utils.js";
import { buildGameIconUrl } from "../shared/formatters.js";
import { ICONS } from "./icons.js";
import {
    bindPortalLifecycle,
    closeOtherFloatingMenus,
    positionPortalPopover,
    registerFloatingMenuCloser,
} from "./portal_utils.js";

const flowPickerRegistry = {};
let activeFlowPickerState = null; // { id, segment: "game" | "flow" }

const QUEUE_GROUP_KEY = "__queue__";
const UNCAT_GROUP_KEY = "__uncat__";

function buildMiniGameIconHtml(game, isQueue = false) {
    if (isQueue) {
        return `<span class="flow-picker-mini-icon is-queue">${ICONS.listChecks}</span>`;
    }
    if (!game) {
        return `<span class="flow-picker-mini-icon">${ICONS.folder}</span>`;
    }
    const execPath = (game.game_exec_path || "").trim();
    const androidPkg = (game.android_package || "").trim();
    const emuDir = (game.emulator_dir || "").trim();
    if (execPath || androidPkg) {
        const url = buildGameIconUrl(execPath, androidPkg, emuDir, 32);
        return `<img class="flow-picker-mini-img" src="${url}" alt="" onerror="onFlowPickerIconError(this)">`;
    }
    return `<span class="flow-picker-mini-icon">${ICONS.sliders}</span>`;
}

export function onFlowPickerIconError(imgEl) {
    if (!imgEl || !imgEl.parentNode) return;
    const span = document.createElement("span");
    span.className = "flow-picker-mini-icon";
    span.innerHTML = ICONS.sliders;
    imgEl.replaceWith(span);
}

function getFlowGroups(mode) {
    const tools = appState.config?.tools || [];
    const games = appState.config?.games || [];
    const queues = appState.config?.queues || [];
    const groups = [];

    if (mode === "target" && queues.length > 0) {
        groups.push({
            key: QUEUE_GROUP_KEY,
            kind: "queue",
            label: "任务序列",
            count: queues.length,
            game: null,
        });
    }

    const gameIdSet = new Set(games.map(g => g.id));
    games.forEach(game => {
        const cnt = tools.filter(t => t.game_id === game.id).length;
        if (cnt > 0) {
            groups.push({
                key: game.id,
                kind: "game",
                label: game.name,
                count: cnt,
                game,
            });
        }
    });

    const uncatCnt = tools.filter(t => !gameIdSet.has(t.game_id)).length;
    if (uncatCnt > 0) {
        groups.push({
            key: UNCAT_GROUP_KEY,
            kind: "uncat",
            label: "未归类",
            count: uncatCnt,
            game: null,
        });
    }

    return groups;
}

function getFlowItemsForGroup(mode, groupKey) {
    const tools = appState.config?.tools || [];
    const games = appState.config?.games || [];
    const queues = appState.config?.queues || [];

    if (mode === "target" && groupKey === QUEUE_GROUP_KEY) {
        return queues.map(q => {
            const steps = q.steps || [];
            const enabledCnt = steps.filter(s => s && s.enabled).length;
            return {
                value: `queue:${q.id}`,
                label: q.name || "日常集中执行序列",
                kind: "queue",
                badgeText: `${enabledCnt}/${steps.length} 步`,
                tooltip: `任务序列: ${q.name || "日常集中执行序列"} (已启用 ${enabledCnt}/${steps.length} 步)`,
                tool: null,
            };
        });
    }

    const gameIdSet = new Set(games.map(g => g.id));
    const matchedTools = groupKey === UNCAT_GROUP_KEY
        ? tools.filter(t => !gameIdSet.has(t.game_id))
        : tools.filter(t => t.game_id === groupKey);

    return matchedTools.map(tool => {
        const execMode = resolveToolExecutionMode(tool);
        const execMeta = getExecutionModeMeta(execMode);
        const adapterName = getAdapterDisplayName(tool.adapter_id || "generic");
        const rawArgs = (execMode === "gui_observe" ? (tool.gui_args || tool.cli_args) : (tool.cli_args || tool.gui_args)) || "";
        const argsDesc = rawArgs.trim() || execMeta.emptyArgsLabel;

        const ovMode = (tool.config_override_mode || "sequence").toLowerCase();
        const hasBb = Boolean(tool.config_override_enabled && ovMode === "blackbox" && Array.isArray(tool.blackbox_profile_files) && tool.blackbox_profile_files.length > 0);
        const hasSeq = Boolean(tool.config_override_enabled && ovMode !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
        const badgeText = hasBb ? "黑盒" : (hasSeq ? "预设" : "");

        return {
            value: mode === "target" ? `tool:${tool.id}` : tool.id,
            label: tool.name,
            kind: "tool",
            badgeText,
            tooltip: `${tool.name}\n适配器: ${adapterName} (${execMeta.shortLabel})\n参数: ${argsDesc}`,
            tool,
        };
    });
}

function resolveGroupKeyFromValue(mode, value, groups) {
    const valStr = String(value || "");
    const tools = appState.config?.tools || [];
    const games = appState.config?.games || [];

    if (mode === "target" && valStr.startsWith("queue:")) {
        return QUEUE_GROUP_KEY;
    }

    const toolId = (mode === "target" && valStr.startsWith("tool:")) ? valStr.slice(5) : valStr;
    const tool = tools.find(t => t.id === toolId);
    if (tool) {
        if (games.some(g => g.id === tool.game_id)) {
            return tool.game_id;
        }
        return UNCAT_GROUP_KEY;
    }

    return groups[0]?.key || "";
}

function resolveDisplayParts(mode, value, pendingGroupKey = "") {
    const groups = getFlowGroups(mode);
    const valStr = String(value || "");
    const committedGroupKey = resolveGroupKeyFromValue(mode, valStr, groups);
    const activeGroupKey = pendingGroupKey || committedGroupKey;
    const activeGroup = groups.find(g => g.key === activeGroupKey) || null;
    const isSwitchingGroup = Boolean(pendingGroupKey && pendingGroupKey !== committedGroupKey);

    let flowLabel = "请选择流程...";
    let flowIconHtml = `<span class="flow-picker-mini-icon">${ICONS.zap}</span>`;
    let flowTooltip = "点击选择流程";
    let isPlaceholder = isSwitchingGroup;

    if (!isSwitchingGroup) {
        const items = getFlowItemsForGroup(mode, activeGroupKey);
        const matchedItem = items.find(it => it.value === valStr);
        if (matchedItem) {
            flowLabel = matchedItem.label;
            flowTooltip = matchedItem.tooltip;
            flowIconHtml = matchedItem.kind === "queue"
                ? `<span class="flow-picker-mini-icon is-queue">${ICONS.listChecks}</span>`
                : `<span class="flow-picker-mini-avatar">${getToolAvatarHtml(matchedItem.tool)}</span>`;
        } else if (valStr) {
            flowLabel = valStr.replace(/^(tool:|queue:)/, "");
            flowTooltip = flowLabel;
        } else {
            isPlaceholder = true;
        }
    }

    const groupLabel = activeGroup ? activeGroup.label : "选择游戏";
    const groupIconHtml = activeGroup
        ? buildMiniGameIconHtml(activeGroup.game, activeGroup.kind === "queue")
        : `<span class="flow-picker-mini-icon">${ICONS.folder}</span>`;

    return {
        groups,
        activeGroupKey,
        groupLabel,
        groupIconHtml,
        groupTooltip: activeGroup ? `所属分类: ${activeGroup.label} (${activeGroup.count} 项)` : "选择游戏或序列",
        flowLabel,
        flowIconHtml,
        flowTooltip,
        isPlaceholder,
    };
}

function buildSegmentsInnerHtml(id, mode, value, pendingGroupKey = "") {
    const parts = resolveDisplayParts(mode, value, pendingGroupKey);
    const safeId = escapeHtml(id);
    const openSeg = activeFlowPickerState && activeFlowPickerState.id === id ? activeFlowPickerState.segment : "";

    return `
        <button type="button"
                class="flow-picker-seg flow-picker-seg-game ${openSeg === "game" ? "is-open" : ""}"
                title="${escapeHtml(parts.groupTooltip)}"
                onclick="toggleFlowPickerSegment('${safeId}', 'game', event)">
            ${parts.groupIconHtml}
            <span class="flow-picker-seg-text">${escapeHtml(parts.groupLabel)}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
        <span class="flow-picker-divider" aria-hidden="true"></span>
        <button type="button"
                class="flow-picker-seg flow-picker-seg-flow ${parts.isPlaceholder ? "is-placeholder" : ""} ${openSeg === "flow" ? "is-open" : ""}"
                title="${escapeHtml(parts.flowTooltip)}"
                onclick="toggleFlowPickerSegment('${safeId}', 'flow', event)">
            ${parts.flowIconHtml}
            <span class="flow-picker-seg-text">${escapeHtml(parts.flowLabel)}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
    `;
}

export function registerFlowPicker(id, opts) {
    const mode = opts.mode || "tool";
    const value = opts.value !== undefined && opts.value !== null ? String(opts.value) : "";
    const groups = getFlowGroups(mode);
    flowPickerRegistry[id] = {
        mode,
        value,
        pendingGroupKey: resolveGroupKeyFromValue(mode, value, groups),
        onChange: typeof opts.onChange === "function" ? opts.onChange : null,
        compact: Boolean(opts.compact),
        fullWidth: Boolean(opts.fullWidth),
    };
}

export function getFlowPickerVal(id) {
    const el = document.getElementById(id);
    if (el && el.hasAttribute("data-val")) {
        return el.getAttribute("data-val") || "";
    }
    return flowPickerRegistry[id]?.value || "";
}

function refreshFlowPickerDom(id) {
    const reg = flowPickerRegistry[id];
    const el = document.getElementById(id);
    if (!reg || !el) return;
    el.setAttribute("data-val", reg.value);
    el.setAttribute("data-group", reg.pendingGroupKey || "");
    el.innerHTML = buildSegmentsInnerHtml(id, reg.mode, reg.value, reg.pendingGroupKey);
}

export function setFlowPickerVal(id, val, silent = true) {
    const strVal = val !== undefined && val !== null ? String(val) : "";
    const reg = flowPickerRegistry[id];
    if (reg) {
        reg.value = strVal;
        reg.pendingGroupKey = resolveGroupKeyFromValue(reg.mode, strVal, getFlowGroups(reg.mode));
    }
    refreshFlowPickerDom(id);
    if (!silent && reg && typeof reg.onChange === "function") {
        reg.onChange(strVal);
    }
}

export function mountFlowPicker(id, opts = {}) {
    const el = document.getElementById(id);
    if (!el) return;
    const valStr = opts.value !== undefined && opts.value !== null
        ? String(opts.value)
        : (el.getAttribute("data-val") || "");
    registerFlowPicker(id, { ...opts, value: valStr });
    el.classList.add("flow-picker");
    el.classList.toggle("compact", Boolean(opts.compact));
    el.classList.toggle("u-w-full", Boolean(opts.fullWidth));
    refreshFlowPickerDom(id);
}

export function renderFlowPickerHtml(id, opts = {}) {
    const valStr = opts.value !== undefined && opts.value !== null ? String(opts.value) : "";
    registerFlowPicker(id, { ...opts, value: valStr });
    const reg = flowPickerRegistry[id];
    const clsParts = ["flow-picker"];
    if (opts.compact) clsParts.push("compact");
    if (opts.fullWidth) clsParts.push("u-w-full");
    if (opts.extraClass) clsParts.push(opts.extraClass);
    return `
    <div id="${escapeHtml(id)}" class="${clsParts.join(" ")}" data-val="${escapeHtml(valStr)}" data-group="${escapeHtml(reg.pendingGroupKey || "")}">
        ${buildSegmentsInnerHtml(id, reg.mode, valStr, reg.pendingGroupKey)}
    </div>`;
}

export function closeAllFlowPickers(revertPending = true) {
    const prevId = activeFlowPickerState?.id || null;
    activeFlowPickerState = null;

    document.querySelectorAll(".flow-picker.open").forEach(el => el.classList.remove("open"));
    document.querySelectorAll(".flow-picker-seg.is-open").forEach(el => el.classList.remove("is-open"));
    const portal = document.getElementById("gabFlowPickerPortalMenu");
    if (portal) portal.classList.remove("open");

    if (revertPending && prevId && flowPickerRegistry[prevId]) {
        const reg = flowPickerRegistry[prevId];
        const committedGroup = resolveGroupKeyFromValue(reg.mode, reg.value, getFlowGroups(reg.mode));
        if (reg.pendingGroupKey !== committedGroup) {
            reg.pendingGroupKey = committedGroup;
            refreshFlowPickerDom(prevId);
        }
    }
}

registerFloatingMenuCloser("flow", () => closeAllFlowPickers(true));

function openSegmentMenu(id, segment) {
    const portal = document.getElementById("gabFlowPickerPortalMenu");
    const rootEl = document.getElementById(id);
    const reg = flowPickerRegistry[id];
    if (!portal || !rootEl || !reg) return;

    activeFlowPickerState = { id, segment };
    rootEl.classList.add("open");
    refreshFlowPickerDom(id);

    // 必须在 refreshFlowPickerDom 重建按钮节点之后再读取 live 锚点，否则 getBoundingClientRect() 会因节点已脱离 DOM 返回 0,0
    const anchorEl = rootEl.querySelector(segment === "game" ? ".flow-picker-seg-game" : ".flow-picker-seg-flow") || rootEl;

    if (segment === "game") {
        const groups = getFlowGroups(reg.mode);
        const curGroup = reg.pendingGroupKey || resolveGroupKeyFromValue(reg.mode, reg.value, groups);
        if (groups.length === 0) {
            portal.innerHTML = `<div class="flow-picker-empty">请先在脚本库中添加脚本</div>`;
        } else {
            portal.innerHTML = groups.map((g, idx) => {
                const isAct = g.key === curGroup;
                const needDivider = reg.mode === "target" && idx === 1 && groups[0].kind === "queue";
                return `
                    ${needDivider ? `<div class="flow-picker-menu-sep"></div>` : ""}
                    <button type="button" class="flow-picker-option ${isAct ? "active" : ""}" data-group-key="${escapeHtml(g.key)}">
                        ${buildMiniGameIconHtml(g.game, g.kind === "queue")}
                        <span class="flow-picker-option-name">${escapeHtml(g.label)}</span>
                        <span class="flow-picker-option-count">${g.count}</span>
                    </button>`;
            }).join("");
        }

        portal.querySelectorAll(".flow-picker-option").forEach(btn => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const chosenGroup = btn.getAttribute("data-group-key") || "";
                const committedGroup = resolveGroupKeyFromValue(reg.mode, reg.value, getFlowGroups(reg.mode));
                reg.pendingGroupKey = chosenGroup;
                const items = getFlowItemsForGroup(reg.mode, chosenGroup);

                if (chosenGroup === committedGroup && reg.value) {
                    closeAllFlowPickers(false);
                    refreshFlowPickerDom(id);
                    return;
                }
                if (items.length === 1) {
                    closeAllFlowPickers(false);
                    setFlowPickerVal(id, items[0].value, false);
                    return;
                }
                if (items.length === 0) {
                    closeAllFlowPickers(true);
                    return;
                }
                // 有多个流程时自动展开右段菜单，引导直接点选目标流程
                openSegmentMenu(id, "flow");
            };
        });

        portal.classList.add("open");
        positionPortalPopover(anchorEl, portal, { minWidth: 120, maxHeight: 260, gap: 3 });
        return;
    }

    const groups = getFlowGroups(reg.mode);
    const activeGroupKey = reg.pendingGroupKey || resolveGroupKeyFromValue(reg.mode, reg.value, groups);
    const items = getFlowItemsForGroup(reg.mode, activeGroupKey);

    if (items.length === 0) {
        portal.innerHTML = `<div class="flow-picker-empty">当前分类下暂无脚本流程</div>`;
    } else {
        portal.innerHTML = items.map(item => {
            const isAct = item.value === reg.value;
            const iconHtml = item.kind === "queue"
                ? `<span class="flow-picker-mini-icon is-queue">${ICONS.listChecks}</span>`
                : `<span class="flow-picker-mini-avatar">${getToolAvatarHtml(item.tool)}</span>`;
            const badgeHtml = item.badgeText
                ? `<span class="flow-picker-option-tag">${escapeHtml(item.badgeText)}</span>`
                : "";
            const checkHtml = isAct ? `<span class="flow-picker-option-check">✓</span>` : "";
            return `
                <button type="button" class="flow-picker-option ${isAct ? "active" : ""}" data-flow-val="${escapeHtml(item.value)}" title="${escapeHtml(item.tooltip)}">
                    ${iconHtml}
                    <span class="flow-picker-option-name">${escapeHtml(item.label)}</span>
                    ${badgeHtml}
                    ${checkHtml}
                </button>`;
        }).join("");
    }

    portal.querySelectorAll(".flow-picker-option").forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            const chosenVal = btn.getAttribute("data-flow-val") || "";
            closeAllFlowPickers(false);
            setFlowPickerVal(id, chosenVal, false);
        };
    });

    portal.classList.add("open");
    positionPortalPopover(anchorEl, portal, { minWidth: 120, maxHeight: 260, gap: 3 });
}

export function toggleFlowPickerSegment(id, segment, event) {
    if (event) event.stopPropagation();
    const portal = document.getElementById("gabFlowPickerPortalMenu");
    if (!portal) return;

    const wasSame = activeFlowPickerState
        && activeFlowPickerState.id === id
        && activeFlowPickerState.segment === segment
        && portal.classList.contains("open");

    closeOtherFloatingMenus("flow");

    const switchingSegmentOnSame = activeFlowPickerState && activeFlowPickerState.id === id && !wasSame;
    closeAllFlowPickers(!switchingSegmentOnSame);
    if (wasSame) return;

    openSegmentMenu(id, segment);
}

export function initFlowPickerGlobalListeners() {
    bindPortalLifecycle({
        isOpen: () => Boolean(activeFlowPickerState),
        getPortal: () => document.getElementById("gabFlowPickerPortalMenu"),
        getAnchor: () => {
            if (!activeFlowPickerState) return null;
            const rootEl = document.getElementById(activeFlowPickerState.id);
            if (!rootEl) return null;
            const segSelector = activeFlowPickerState.segment === "game"
                ? ".flow-picker-seg-game"
                : ".flow-picker-seg-flow";
            return rootEl.querySelector(segSelector) || rootEl;
        },
        onReposition: (anchor, portal) => positionPortalPopover(anchor, portal, { minWidth: 120, maxHeight: 260, gap: 3 }),
        onClose: () => closeAllFlowPickers(true),
        ignoreClickSelector: ".flow-picker, #gabFlowPickerPortalMenu",
    });
}
