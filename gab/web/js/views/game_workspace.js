// 脚本库顶层游戏标签轨、游戏环境概览与脚本卡片容器渲染
import { appState, uiState, isCollapsed } from '../core/state.js';
import { escapeHtml, toggleTabsPopover } from '../core/utils.js';
import { ICONS } from '../ui/icons.js';
import { getGameIconHtml, renderGameEnvModulesHtml } from './tools_cockpit.js';
import { ensureWindowMonitorsLoaded } from './game_window_panel.js';
import { renderSingleToolCardHtml } from './tool_cards.js';
import { initCliChecklistForTool } from './tool_modals.js';
import { addToolToGame, openCreateGameModal } from './game_modals.js';

export function syncToolsMasonryColumns() {
    const container = document.getElementById("toolsGridContainer");
    if (!container) return;

    const cards = Array.from(container.querySelectorAll(".tool-card"));
    if (cards.length === 0) return;

    cards.sort((a, b) => Number(a.dataset.toolOrder || 0) - Number(b.dataset.toolOrder || 0));

    const isNarrow = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1120px)").matches;
    const useSingleCol = container.classList.contains("view-single-col") || isNarrow;

    if (useSingleCol) {
        const alreadyFlat = container.querySelector(":scope > .tools-masonry-col") === null
            && cards.every((card, idx) => container.children[idx] === card);
        if (alreadyFlat) return;
        container.replaceChildren(...cards);
        return;
    }

    const existingCols = Array.from(container.querySelectorAll(":scope > .tools-masonry-col"));
    if (existingCols.length === 2) {
        const col0Matches = cards.filter((_, idx) => idx % 2 === 0);
        const col1Matches = cards.filter((_, idx) => idx % 2 === 1);
        const alreadySynced = existingCols[0].children.length === col0Matches.length
            && existingCols[1].children.length === col1Matches.length
            && col0Matches.every((card, i) => existingCols[0].children[i] === card)
            && col1Matches.every((card, i) => existingCols[1].children[i] === card);
        if (alreadySynced) return;
    }

    const col0 = document.createElement("div");
    col0.className = "tools-masonry-col";
    const col1 = document.createElement("div");
    col1.className = "tools-masonry-col";

    cards.forEach((card, idx) => {
        (idx % 2 === 0 ? col0 : col1).appendChild(card);
    });

    container.replaceChildren(col0, col1);
}

export function addToolToActiveGame() {
    if (uiState.currentActiveGameId && uiState.currentActiveGameId !== "uncategorized") {
        addToolToGame(uiState.currentActiveGameId);
    } else {
        openCreateGameModal();
    }
}

export function renderToolsGrid() {
    const tabsContainer = document.getElementById("gameTabsContainer");
    const baseSettingsContainer = document.getElementById("gameActiveBaseSettingsContainer");
    const countTag = document.getElementById("currentMountedCountTag");
    const toolsContainer = document.getElementById("toolsGridContainer");
    if (!toolsContainer) return;

    const games = appState.config.games || [];
    const tools = appState.config.tools || [];

    if (games.length === 0 && tools.length === 0) {
        if (tabsContainer) tabsContainer.innerHTML = "";
        if (baseSettingsContainer) baseSettingsContainer.innerHTML = "";
        if (countTag) countTag.textContent = "0 个脚本";
        toolsContainer.innerHTML = `
        <div class="empty-card-lg">
            <div class="ws-hero-title">暂无纳管的游戏与脚本</div>
            <div class="ws-hero-desc">点击右上角【新建游戏】添加游戏，或直接将脚本子目录放入 GAB 根目录的 tools/ 文件夹后扫描导入。</div>
            <div class="discovery-empty-actions">
                <button class="btn btn-primary" onclick="openCreateGameModal()">${ICONS.play} <span>立即新建游戏</span></button>
                <button class="btn" onclick="openLocalToolsDiscoveryModal()"><span>扫描本地 tools/ 导入</span></button>
            </div>
        </div>`;
        return;
    }

    const uncatTools = tools.filter(t => !games.some(g => g.id === t.game_id));
    const hasActive = games.some(g => g.id === uiState.currentActiveGameId) || (uiState.currentActiveGameId === "uncategorized" && uncatTools.length > 0);
    if (!hasActive) {
        uiState.currentActiveGameId = games.length > 0 ? games[0].id : (uncatTools.length > 0 ? "uncategorized" : "");
        localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
    }

    if (tabsContainer) {
        let tabsHtml = games.map(game => {
            const count = tools.filter(t => t.game_id === game.id).length;
            const isActive = game.id === uiState.currentActiveGameId;
            return `
            <div class="game-tab-item ${isActive ? 'active' : ''}" data-game-id="${escapeHtml(game.id)}" onclick="selectGameTab('${game.id}')" title="${escapeHtml(game.name)}">
                ${getGameIconHtml(game, true)}
                <span class="game-tab-name">${escapeHtml(game.name)}</span>
                <span class="game-tab-badge">${count}</span>
            </div>`;
        }).join("");

        if (uncatTools.length > 0) {
            const isUncatActive = uiState.currentActiveGameId === "uncategorized";
            tabsHtml += `
            <div class="game-tab-item ${isUncatActive ? 'active' : ''}" onclick="selectGameTab('uncategorized')" title="未归类脚本">
                <div class="ws-icon-slot">${ICONS.folder}</div>
                <span class="game-tab-name">未归类脚本</span>
                <span class="game-tab-badge">${uncatTools.length}</span>
            </div>`;
        }
        tabsContainer.innerHTML = tabsHtml;
    }

    if (baseSettingsContainer) {
        if (uiState.currentActiveGameId === "uncategorized") {
            baseSettingsContainer.innerHTML = `
            <div class="game-env-header-row u-pb-2">
                <div class="game-env-info-left">
                    <div class="game-env-avatar flex-center text-sub">${ICONS.folder}</div>
                    <div>
                        <div class="flex-row gap-2">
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
                const platformBadge = activeGame.platform === "pc"
                    ? `<span class="tag u-shrink-0">PC</span>`
                    : `<span class="tag tag-primary u-shrink-0">模拟器</span>`;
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
                <div class="game-env-header-row" data-game-id="${escapeHtml(activeGame.id)}">
                    <div class="game-env-info-left">
                        ${getGameIconHtml(activeGame, false)}
                        <div class="game-env-meta-row">
                            <span class="game-env-title" title="${escapeHtml(activeGame.name)}">${escapeHtml(activeGame.name)}</span>
                            ${platformBadge}
                            ${pathSummaryHtml}
                        </div>
                    </div>
                    <div class="game-env-actions-right">
                        <button class="btn btn-sm btn-game-launch" onclick="launchGameClient('${activeGame.id}')" title="启动当前游戏或关联模拟器">
                            ${ICONS.play}
                            <span>启动游戏</span>
                        </button>
                        <button class="btn btn-sm" onclick="openEditGameModal('${activeGame.id}')" title="编辑游戏路径与模拟器目录">
                            ${ICONS.settings}
                            <span>编辑游戏</span>
                        </button>
                        <button class="btn-icon danger ctrl-sm-square" onclick="deleteGame('${activeGame.id}')" title="删除游戏条目">
                            ${ICONS.trash}
                        </button>
                    </div>
                </div>
                ${renderGameEnvModulesHtml(activeGame)}`;
                if ((activeGame.platform === "pc" || activeGame.platform === "emulator")
                    && !isCollapsed(`sub_game_window_${activeGame.id}`, true)) {
                    ensureWindowMonitorsLoaded(activeGame.id, !uiState.monitorsLoaded);
                }
            } else {
                baseSettingsContainer.innerHTML = "";
            }
        }
    }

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
        <div class="empty-surface-lg">
            <div class="ws-section-subtitle">暂未添加脚本。</div>
            <button class="btn btn-primary" onclick="addToolToGame('${uiState.currentActiveGameId}')">+ 为【${escapeHtml(gName)}】添加脚本</button>
        </div>`;
    } else {
        toolsContainer.innerHTML = currentTools.map((t, idx) => renderSingleToolCardHtml(t, idx)).join("");
        syncToolsMasonryColumns();
    }

    currentTools.forEach(tool => {
        initCliChecklistForTool(tool, false, false);
    });
}

export function toggleGameTabsOverflowMenu(event) {
    const games = appState.config?.games || [];
    const tools = appState.config?.tools || [];
    const uncatCount = tools.filter(t => !games.some(g => g.id === t.game_id)).length;
    const rows = games.map(g => {
        const cnt = tools.filter(t => t.game_id === g.id).length;
        const activeCls = g.id === uiState.currentActiveGameId ? "active" : "";
        return `
        <button type="button" class="tabs-popover-item ${activeCls}" onclick="closeAllTabsPopovers(); selectGameTab('${escapeHtml(g.id)}')">
            <span class="tabs-popover-item-left">${getGameIconHtml(g, true)}<span class="tabs-popover-item-name">${escapeHtml(g.name)}</span></span>
            <span class="game-tab-badge">${cnt}</span>
        </button>`;
    });
    if (uncatCount > 0) {
        const activeCls = uiState.currentActiveGameId === "uncategorized" ? "active" : "";
        rows.push(`
        <button type="button" class="tabs-popover-item ${activeCls}" onclick="closeAllTabsPopovers(); selectGameTab('uncategorized')">
            <span class="tabs-popover-item-left">${ICONS.folder}<span class="tabs-popover-item-name">未归类脚本</span></span>
            <span class="game-tab-badge">${uncatCount}</span>
        </button>`);
    }
    const html = rows.length
        ? `<div class="tabs-popover-title">切换游戏标签 (${rows.length})</div>${rows.join("")}`
        : `<div class="tabs-popover-title">暂无游戏标签</div>`;
    toggleTabsPopover("toolsTabsMenu", html, event, "games");
}
