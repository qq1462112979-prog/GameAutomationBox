import { appState, uiState, isCollapsed } from '../core/state.js';
import { escapeHtml, getAdapterDisplayName, getAdapterSummary, getExecutionModeMeta, getToolAvatarHtml, resolveToolExecutionMode, resolveToolTakeoverMode } from '../core/utils.js';
import { renderGabSelectHtml } from '../ui/select.js';
import { ICONS } from '../ui/icons.js';
import { getEffectiveGamePolicyMeta } from './tools_cockpit.js';
import { launchToolGuiOnly, onToolGameChange } from './tool_actions.js';
import { buildEffectiveRuleSummary } from './tool_watchdog.js';
import { openToolConfigModal } from './tool_config.js';
import { refreshCliOptionsForTool, syncCheckboxesFromInput } from './tool_modals.js';
import {
    buildToolParamsSectionHtml,
    buildToolPathsMetaUpdateHtml,
    buildToolWatchdogSectionHtml,
} from './tool_card_sections.js';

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
            const nextBadgeHtml = buildToolRunningBadgeHtml(runInfo, presence);
            if (badgeSlot.dataset.renderedSig !== nextBadgeHtml) {
                badgeSlot.dataset.renderedSig = nextBadgeHtml;
                badgeSlot.innerHTML = nextBadgeHtml;
            }
        }

        const actionSlot = document.getElementById(`tool_run_action_${tool.id}`);
        if (actionSlot) {
            const nextActionSig = rt.isTaskRunning ? "running" : "idle";
            if (actionSlot.dataset.renderedSig !== nextActionSig) {
                actionSlot.dataset.renderedSig = nextActionSig;
                actionSlot.innerHTML = buildToolRunActionHtml(tool.id, rt.isTaskRunning);
            }
        }

        const guiBtn = document.getElementById(`tool_gui_btn_${tool.id}`);
        if (guiBtn) {
            const mode = resolveToolTakeoverMode(tool);
            guiBtn.classList.toggle("is-active-gui", rt.isGuiRunning);
            if (mode === "native_window") {
                guiBtn.title = rt.isGuiRunning ? "窗口运行中（点击前置唤起）" : "启动并接管窗口";
            } else {
                guiBtn.title = rt.isGuiRunning ? "客户端运行中（点击前置唤起）" : "启动客户端 (GUI)";
            }
        }

        const webBtn = document.getElementById(`tool_web_btn_${tool.id}`);
        if (webBtn) {
            webBtn.classList.toggle("is-active-service", rt.isWebRunning);
            webBtn.title = rt.isWebRunning ? "Web 服务在线（点击进入 WebUI 接管面板）" : "拉起并接管 WebUI";
        }
    });
}

export function buildToolTakeoverActionsHtml(tool, rt) {
    const mode = resolveToolTakeoverMode(tool);
    if (mode === "none") return "";

    const ad = getAdapterSummary(tool.adapter_id || "generic");
    const hasGuiPath = Boolean((tool.gui_exec_path || tool.cli_exec_path || "").trim());
    const safeId = escapeHtml(tool.id);

    if (mode === "webui") {
        const guiTitle = rt.isGuiRunning ? "客户端运行中（点击前置唤起）" : "启动客户端 (GUI)";
        const webTitle = rt.isWebRunning ? "Web 服务在线（点击进入 WebUI 接管面板）" : "拉起并接管 WebUI";
        const showHostGui = hasGuiPath && ad?.web_launch_mode !== "cli";
        return `
            ${showHostGui ? `<button id="tool_gui_btn_${safeId}" class="btn-icon tool-action-icon ${rt.isGuiRunning ? 'is-active-gui' : ''}" onclick="launchToolGuiOnly('${safeId}')" title="${guiTitle}" aria-label="启动客户端">${ICONS.window}</button>` : ""}
            <button id="tool_web_btn_${safeId}" class="btn-icon tool-action-icon ${rt.isWebRunning ? 'is-active-service' : ''}" onclick="openToolWebUiInGab('${safeId}')" title="${webTitle}" aria-label="接管 WebUI">${ICONS.externalLink}</button>
        `;
    }

    if (mode === "native_window") {
        const winTitle = rt.isGuiRunning ? "窗口运行中（点击前置唤起）" : "启动并接管窗口";
        return `<button id="tool_gui_btn_${safeId}" class="btn-icon tool-action-icon ${rt.isGuiRunning ? 'is-active-gui' : ''}" onclick="takeoverToolNativeWindow('${safeId}', 'focus', true)" title="${winTitle}" aria-label="接管窗口">${ICONS.window}</button>`;
    }

    return "";
}

export function renderSingleToolCardHtml(tool, orderIndex = 0) {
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
    const wdPolicy = wd.on_stuck_policy || "terminate_and_next";

    const toolAdapterId = tool.adapter_id || "generic";
    const adapterDisplayName = getAdapterDisplayName(toolAdapterId);
    const adapterBadgeHtml = `<span class="tag ${toolAdapterId === 'generic' ? '' : 'tag-primary'}">${escapeHtml(adapterDisplayName)}</span>`;
    const execMode = resolveToolExecutionMode(tool);
    const execModeMeta = getExecutionModeMeta(execMode);
    const adSummary = getAdapterSummary(toolAdapterId);
    const showCliChecklist = execMode === "cli" || (execMode === "config_driven" && (adSummary?.has_cli_flags || adSummary?.supports_help_probe !== false));
    const overrideMode = (tool.config_override_mode || "sequence").toLowerCase();
    const hasCardSeqPreset = Boolean(tool.config_override_enabled && overrideMode !== "blackbox" && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const hasBlackboxProfile = Boolean(tool.config_override_enabled && overrideMode === "blackbox" && Array.isArray(tool.blackbox_profile_files) && tool.blackbox_profile_files.length > 0);
    const cardSeqEnabledCnt = hasCardSeqPreset ? tool.task_overrides.filter(t => t && t.enabled).length : 0;
    const showSandboxStrip = Boolean(
        adSummary?.has_task_sequence
        || adSummary?.supports_schema_edit
        || adSummary?.has_config_files
        || hasBlackboxProfile
        || (tool.root_dir || "").trim()
    );

    const gameOptions = [
        { value: "", label: "未归类" },
        ...(appState.config.games || []).map(g => ({ value: g.id, label: g.name }))
    ];

    const gameSelectHtml = renderGabSelectHtml(`tool_game_id_${tool.id}`, gameOptions, tool.game_id || "", (val) => onToolGameChange(tool.id, val), "u-w-full compact");
    const summaryText = buildEffectiveRuleSummary(tool, activeGame);
    const latestVerText = up.latest_version || "未检测";
    const hasGithubRepo = Boolean((up.github_repo || "").trim());
    const remoteLinkTitle = hasGithubRepo
        ? "点击用默认浏览器打开对应的 GitHub 页面"
        : "请先在「基础属性」中填写 GitHub 仓库 (owner/repo)";

    return `
    <div id="${cardId}" data-tool-order="${orderIndex}" class="collapsible-card tool-card ${rt.cardStateClass} ${cardCollapsed ? 'is-collapsed' : ''}" oncontextmenu="showToolContextMenu(event, '${tool.id}')">
        <div class="collapsible-header" onclick="toggleCollapsible('${cardId}')">
            <div class="collapsible-title">
                ${ICONS.chevron}
                ${getToolAvatarHtml(tool)}
                <div class="tool-card-min-w">
                    <div class="tool-card-head-row">
                        <span class="tool-card-title-text">${escapeHtml(tool.name)}</span>
                        ${adapterBadgeHtml}
                        <span id="tool_run_badge_${tool.id}" class="tool-run-badge-slot">${buildToolRunningBadgeHtml(runInfo, presence)}</span>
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
                ${buildToolTakeoverActionsHtml(tool, rt)}
                ${showSandboxStrip ? `<button class="btn-icon tool-action-icon" onclick="openToolConfigModal('${escapeHtml(tool.id)}')" title="沙盒序列预设 / 黑盒配置模板 / 只读槽位" aria-label="沙盒配置预设">${ICONS.listChecks}</button>` : ""}
                <button class="btn-icon tool-action-icon" onclick="openAdapterSettings('${tool.id}')" title="适配器设置与目录探测" aria-label="适配器设置">${ICONS.sliders}</button>
                <span class="tool-header-divider"></span>
                <button class="btn-icon tool-action-icon" onclick="cloneToolConfig('${tool.id}')" title="复制脚本流程 (生成副本)" aria-label="复制脚本">${ICONS.copy}</button>
                <button class="btn-icon danger tool-action-icon" onclick="deleteTool('${tool.id}')" title="移除脚本" aria-label="移除脚本">${ICONS.trash}</button>
            </div>
        </div>

        <div class="collapsible-body flex-col gap-25">
            <div class="policy-summary-strip" id="tool_rule_summary_${tool.id}">
                <b>生效链路:</b>
                <span>${escapeHtml(summaryText)}</span>
            </div>

            ${buildToolParamsSectionHtml(tool, {
                paramsSubId,
                paramsCollapsed,
                execMode,
                execModeMeta,
                showCliChecklist,
                activeGame,
                showSandboxStrip,
                adSummary,
                hasCardSeqPreset,
                hasBlackboxProfile,
                cardSeqEnabledCnt,
            })}

            ${buildToolWatchdogSectionHtml(tool, {
                wdSubId,
                wdCollapsed,
                wdEnabled,
                wdMax,
                wdIdle,
                wdMinRt,
                wdRetries,
                wdRetryGame,
                wdMonGame,
                wdLogEv,
                wdBlockMode,
                wdRestartGrace,
                wdResident,
                wdGameExitDone,
                wdBlockedKws,
                wdPolicy,
            })}

            ${buildToolPathsMetaUpdateHtml(tool, {
                pathsSubId,
                pathsCollapsed,
                metaSubId,
                metaCollapsed,
                updateSubId,
                updateCollapsed,
                up,
                gameSelectHtml,
                hasGithubRepo,
                remoteLinkTitle,
                latestVerText,
            })}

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
