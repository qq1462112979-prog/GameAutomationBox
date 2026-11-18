import { appState, uiState, isCollapsed } from "../core/state.js";
import { escapeHtml, getAdapterDisplayName, getAdapterSummary, getExecutionModeMeta, getToolAvatarHtml, resolveToolExecutionMode, resolveToolTakeoverMode } from "../core/utils.js";
import { renderGabSelectHtml } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderEmptyDashedBox } from "../ui/primitives.js";
import { getEffectiveGamePolicyMeta, getGameIconHtml, renderPolicySelectorHtml } from "./tools_cockpit.js";
import { onToolGameChange } from "./tool_actions.js";
import { addToolToGame, initCliChecklistForTool, openCreateGameModal } from "./tool_modals.js";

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
    const execMode = resolveToolExecutionMode(tool);
    const execModeMeta = getExecutionModeMeta(execMode);
    const adSummary = getAdapterSummary(toolAdapterId);
    const showCliChecklist = execMode === "cli" || (execMode === "config_driven" && (adSummary?.has_cli_flags || adSummary?.supports_help_probe !== false));
    const hasCardSeqPreset = Boolean(tool.config_override_enabled && Array.isArray(tool.task_overrides) && tool.task_overrides.length > 0);
    const cardSeqEnabledCnt = hasCardSeqPreset ? tool.task_overrides.filter(t => t && t.enabled).length : 0;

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
                ${buildToolTakeoverActionsHtml(tool, rt)}
                ${(adSummary?.has_task_sequence || adSummary?.supports_schema_edit) ? `<button class="btn-icon tool-action-icon" onclick="openToolConfigModal('${escapeHtml(tool.id)}')" title="内部任务序列与配置文件" aria-label="任务序列配置">${ICONS.listChecks}</button>` : ""}
                <button class="btn-icon tool-action-icon" onclick="openAdapterSettings('${tool.id}')" title="适配器设置与目录探测" aria-label="适配器设置">${ICONS.sliders}</button>
                <span class="tool-header-divider"></span>
                <button class="btn-icon tool-action-icon" onclick="cloneToolConfig('${tool.id}')" title="复制脚本流程 (生成副本)" aria-label="复制脚本">${ICONS.copy}</button>
                <button class="btn-icon danger tool-action-icon" onclick="deleteTool('${tool.id}')" title="移除脚本" aria-label="移除脚本">${ICONS.trash}</button>
            </div>
        </div>

        <div class="collapsible-body u-pc-e545c0">
            <div class="policy-summary-strip" id="tool_rule_summary_${tool.id}">
                <b>生效链路:</b>
                <span>${escapeHtml(summaryText)}</span>
            </div>

            <!-- 板块 1：启动方式与参数 -->
            <div id="${paramsSubId}" class="collapsible-sub ${paramsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${paramsSubId}')">
                    <div class="u-pc-8834a2">
                        ${ICONS.chevron}
                        ${ICONS.sliders}
                        <span>${execMode === "gui_observe" ? "启动方式与观测模式" : (execMode === "config_driven" ? "配置驱动与启动参数" : "启动参数")}</span>
                    </div>
                    <span class="tag ${execModeMeta.tagClass}" title="${tool.execution_mode_override ? '已启用单卡执行模式覆盖（可在「适配器设置」弹窗调整）' : escapeHtml(execModeMeta.label)}">${escapeHtml(execModeMeta.shortLabel)}${tool.execution_mode_override ? ' · 覆盖' : ''}</span>
                </div>
                <div class="collapsible-sub-body u-pc-e545c0">
                    ${execMode === "gui_observe" ? `
                    <div class="tool-exec-mode-guide is-gui">
                        <div class="tool-exec-mode-head">
                            <span class="tool-exec-mode-dot is-gui"></span>
                            <strong>纯 GUI 观测模式 · 无需填写 CLI 参数</strong>
                        </div>
                        <div class="tool-exec-mode-desc">
                            当前工具由图形客户端直接拉起并保持可见窗口，系统已安全跳过后台 <code>--help</code> 探测，通过进程存活、窗口接管与日志采集纳入生命周期管理。
                        </div>
                    </div>
                    <div>
                        <label class="u-pc-1ed469">GUI 附加启动参数 (选填，通常留空)</label>
                        <input id="tool_gui_args_${tool.id}" class="input font-mono tool-cli-args-input" value="${escapeHtml(tool.gui_args || '')}" placeholder="通常留空；仅在需要向图形客户端附加参数时填写">
                    </div>` : `
                    ${execMode === "config_driven" ? `
                    <div class="tool-exec-mode-guide is-config">
                        <div class="tool-exec-mode-head">
                            <span class="tool-exec-mode-dot is-config"></span>
                            <strong>配置文件驱动模式 · 命令行参数通常留空</strong>
                        </div>
                        <div class="tool-exec-mode-desc">
                            任务行为主要由工具本地配置文件控制，GAB 负责前置游戏环境、stdout/外部日志采集与看门狗守护。
                        </div>
                    </div>` : ""}
                    <div>
                        <div class="u-pc-acd694">
                            <label class="u-pc-1ed469">${execMode === "config_driven" ? "附加命令行参数 (可选)" : "命令行参数"}</label>
                            <div class="u-pc-91f6c3" id="tool_cli_presets_${tool.id}"></div>
                        </div>
                        <input id="tool_cli_args_${tool.id}" class="input font-mono tool-cli-args-input" value="${escapeHtml(tool.cli_args || '')}" oninput="syncCheckboxesFromInput('${tool.id}')" placeholder="${execMode === 'config_driven' ? '可选：通常留空，由工具配置文件控制任务' : '留空或填写脚本启动参数'}">
                    </div>`}
                    ${(!activeGame || activeGame.platform === "emulator") ? `
                    <div class="tool-emu-override-row">
                        <div class="tool-emu-override-info">
                            <span class="tool-emu-override-label">覆盖模拟器实例索引</span>
                            <span class="tool-emu-override-hint">留空跟随所属游戏默认${activeGame ? ` (#${activeGame.emulator_index ?? 0})` : ""}，填写数字可单卡切号多开</span>
                        </div>
                        <input id="tool_emu_idx_override_${tool.id}" type="number" min="0" max="64" class="input tool-emu-override-input" value="${tool.emulator_index_override !== null && tool.emulator_index_override !== undefined ? tool.emulator_index_override : ''}" placeholder="默认">
                    </div>` : ""}

                    ${showCliChecklist ? `
                    <div>
                        <div class="u-pc-d1d633">
                            <div class="u-pc-2873cc">参数对照表</div>
                            <button type="button" class="btn btn-sm u-pc-8cd9f0" onclick="refreshCliOptionsForTool('${tool.id}')">刷新</button>
                        </div>
                        <div id="tool_cli_checklist_${tool.id}" class="cli-options-checklist">
                            <div class="u-pc-cd4144">载入中...</div>
                        </div>
                    </div>` : ""}

                    ${(adSummary?.has_task_sequence || adSummary?.supports_schema_edit) ? `
                    <div class="tool-cfg-seq-strip ${hasCardSeqPreset ? 'is-preset-active' : ''}">
                        <div class="tool-cfg-seq-info">
                            <div class="tool-cfg-seq-title-row">
                                <span class="tool-cfg-seq-label">工具内部任务序列预设</span>
                                ${hasCardSeqPreset ? `<span class="tag tag-primary adapter-tag-sm">本卡预设 ${cardSeqEnabledCnt}/${tool.task_overrides.length}</span>` : `<span class="tag adapter-tag-sm">跟随工具配置</span>`}
                            </div>
                            <span class="tool-cfg-seq-hint">${hasCardSeqPreset
                                ? `运行本卡前自动拍照快照并临时覆写${tool.config_instance_id ? ` (实例: ${escapeHtml(tool.config_instance_id)})` : ""}，结束后无损还原`
                                : "可单独预设本卡的任务勾选与顺序（不动磁盘源文件），或探测文件槽位"}</span>
                        </div>
                        <div class="tool-cfg-seq-actions">
                            ${hasCardSeqPreset ? `<button type="button" class="btn btn-sm" onclick="clearToolCardPresetOverride('${escapeHtml(tool.id)}', false)" title="清除本卡预设，恢复跟随工具本地配置">还原</button>` : ""}
                            <button type="button" class="btn btn-sm ${hasCardSeqPreset ? 'btn-primary' : ''}" onclick="openToolConfigModal('${escapeHtml(tool.id)}')">${ICONS.listChecks}<span>${hasCardSeqPreset ? '编辑序列预设' : '配置任务序列'}</span></button>
                        </div>
                    </div>` : ""}
                </div>
            </div>

            <!-- 板块 2：看门狗与自愈 (Watchdog) -->
            <div id="${wdSubId}" class="collapsible-sub ${wdCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${wdSubId}')">
                    <div class="u-pc-8834a2">
                        ${ICONS.chevron}
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                        <span>监控与自愈 (Watchdog)</span>
                    </div>
                    <span id="wd_badge_${tool.id}" class="tag ${wdEnabled ? 'tag-active' : ''}">${wdEnabled ? `${wdMax}m/${wdIdle}m · 重试${wdRetries}次` : '未启用'}</span>
                </div>
                <div class="collapsible-sub-body u-pc-13dc06">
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
                            <div class="u-pc-e545c0">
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

                                <div class="wd-grid-2 u-pc-fd63f4">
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
                                    <input id="tool_wd_blocked_kws_${tool.id}" class="input u-pc-2793ba" value="${escapeHtml(wdBlockedKws)}" placeholder="连接已断开, 账号被顶下线, 致命错误" ${wdLogEv ? '' : 'disabled'}>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <!-- 顺利完成判定部分 -->
                            <div class="u-pc-13dc06">
                                <div class="wd-section-lead green">● 顺利完成判定</div>
                                <div class="wd-grid-2">
                                    <div class="wd-mode-card" id="wrap_wd_game_exit_done_${tool.id}" style="${wdMonGame ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-switch-inline">
                                            <input type="checkbox" class="gab-switch" id="tool_wd_game_exit_done_${tool.id}" ${wdGameExitDone ? 'checked' : ''} ${wdMonGame ? '' : 'disabled'}>
                                            <span>黑盒完结：游戏退出且脚本静默即完成</span>
                                        </label>
                                    </div>
                                    <div class="wd-mode-card u-pc-b7a526">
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
                            <div class="u-pc-e545c0">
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
                            <div class="u-pc-4b4066">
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
                    <div class="u-pc-8834a2">
                        ${ICONS.chevron}
                        ${ICONS.folder}
                        <span>路径设置</span>
                    </div>
                    <span class="tag">${tool.root_dir ? "已绑定" : "未绑定"}</span>
                </div>
                <div class="collapsible-sub-body u-pc-e545c0">
                    <div>
                        <label class="u-pc-07f085">安装根目录</label>
                        <div class="input-group">
                            <input id="tool_root_dir_${tool.id}" class="input u-pc-a239ee" value="${escapeHtml(tool.root_dir || '')}" placeholder="如 D:\\Tools\\MyScript">
                            <button class="btn-icon u-pc-7bed4d" onclick="pickFolderForField('tool_root_dir_${tool.id}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>

                    <div class="u-pc-cd2bda">
                        <div>
                            <label class="u-pc-07f085">执行程序 (CLI)</label>
                            <div class="input-group">
                                <input id="tool_cli_path_${tool.id}" class="input u-pc-a239ee" value="${escapeHtml(tool.cli_exec_path || '')}" placeholder="run.py / script.exe">
                                <button class="btn-icon u-pc-7bed4d" onclick="pickFileForField('tool_cli_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label class="u-pc-07f085">前端程序 (GUI)</label>
                            <div class="input-group">
                                <input id="tool_gui_path_${tool.id}" class="input u-pc-a239ee" value="${escapeHtml(tool.gui_exec_path || '')}" placeholder="gui.exe (选填)">
                                <button class="btn-icon u-pc-7bed4d" onclick="pickFileForField('tool_gui_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label class="u-pc-07f085">外部日志路径 (选填，留空则用控制台流)</label>
                        <div class="input-group">
                            <input id="tool_ext_log_${tool.id}" class="input u-pc-a239ee" value="${escapeHtml(tool.external_log_path || '')}" placeholder="如 .log/log.txt">
                            <button class="btn-icon u-pc-7bed4d" onclick="pickFileForField('tool_ext_log_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 4：基础属性 -->
            <div id="${metaSubId}" class="collapsible-sub ${metaCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${metaSubId}')">
                    <div class="u-pc-8834a2">
                        ${ICONS.chevron}
                        ${ICONS.settings}
                        <span>基础属性</span>
                    </div>
                    <span class="tag">属性</span>
                </div>
                <div class="collapsible-sub-body u-pc-cd2bda">
                    <div>
                        <label class="u-pc-07f085">工具名称</label>
                        <input id="tool_name_${tool.id}" class="input u-pc-8002de" value="${escapeHtml(tool.name || '')}">
                    </div>
                    <div>
                        <label class="u-pc-07f085">所属游戏</label>
                        ${gameSelectHtml}
                    </div>
                    <div class="u-col-span-full">
                        <label class="u-pc-07f085">GitHub 仓库</label>
                        <input id="tool_repo_${tool.id}" class="input u-pc-8002de" value="${escapeHtml(up.github_repo || '')}" placeholder="owner/repo">
                    </div>
                    <div class="u-col-span-full">
                        <label class="u-pc-07f085">Web 地址 (可选)</label>
                        <input id="tool_web_url_${tool.id}" class="input input-sm" value="${escapeHtml(tool.web_ui_url || '')}" placeholder="http://127.0.0.1:8080">
                    </div>
                </div>
            </div>

            <!-- 板块 5：版本更新 -->
            <div id="${updateSubId}" class="collapsible-sub ${updateCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${updateSubId}')">
                    <div class="u-pc-8834a2">
                        ${ICONS.chevron}
                        ${ICONS.download}
                        <span>版本更新</span>
                    </div>
                    <div class="u-pc-8834a2">
                        <span id="tool_upd_tag_ver_${tool.id}" class="tag">本地: ${escapeHtml(up.current_version || "未知")}</span>
                        <span class="tag">最新: ${escapeHtml(up.latest_version || "未检测")}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body u-pc-209719">
                    <div class="u-pc-022879">
                        <div>本地：<b id="tool_upd_body_ver_${tool.id}" class="tool-local-ver-text">${escapeHtml(up.current_version || "未知")}</b> · 最新：<button type="button" class="tool-remote-ver-link ${hasGithubRepo ? '' : 'is-unconfigured'}" onclick="openToolGithubVersion('${tool.id}')" title="${escapeHtml(remoteLinkTitle)}"><span>${escapeHtml(latestVerText)}</span>${ICONS.externalLink}</button></div>
                    </div>
                    <div class="u-pc-492ec0">
                        <span class="u-pc-8ab081" id="tool_upd_status_${tool.id}"></span>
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
        <div class="u-pc-82834b">
            <div class="u-pc-19aefc">暂无纳管的游戏与脚本</div>
            <div class="u-pc-596708">请点击右上方的【新建游戏】创建您的第一款二游，并在游戏标签页下添加脚本程序。</div>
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
                <div class="u-pc-377daa">${ICONS.folder}</div>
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
            <div class="game-env-header-row u-pc-0bca96">
                <div class="game-env-info-left">
                    <div class="game-env-avatar u-pc-8306fa">${ICONS.folder}</div>
                    <div>
                        <div class="u-pc-492ec0">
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
                        <button class="btn-icon danger u-pc-7bed4d" onclick="deleteGame('${activeGame.id}')" title="删除游戏条目">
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
        <div class="u-pc-b3f62f">
            <div class="u-pc-1fa7c5">暂未添加脚本，点击下方按钮添加。</div>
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
