// 脚本卡片内部子板块 HTML 构造函数（拆解 renderSingleToolCardHtml 巨石模板）
import { escapeHtml } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";

export function buildToolParamsSectionHtml(tool, ctx) {
    const { paramsSubId, paramsCollapsed, execMode, execModeMeta, showCliChecklist, activeGame, showSandboxStrip, adSummary, hasCardSeqPreset, hasBlackboxProfile, cardSeqEnabledCnt } = ctx;
    return `
            <div id="${paramsSubId}" class="collapsible-sub ${paramsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${paramsSubId}')">
                    <div class="flex-row gap-sm">
                        ${ICONS.chevron}
                        ${ICONS.sliders}
                        <span>${execMode === "gui_observe" ? "启动方式与观测模式" : (execMode === "config_driven" ? "配置驱动与启动参数" : "启动参数")}</span>
                    </div>
                    <span class="tag ${execModeMeta.tagClass}" title="${tool.execution_mode_override ? '已启用单卡执行模式覆盖（可在「适配器设置」弹窗调整）' : escapeHtml(execModeMeta.label)}">${escapeHtml(execModeMeta.shortLabel)}${tool.execution_mode_override ? ' · 覆盖' : ''}</span>
                </div>
                <div class="collapsible-sub-body flex-col gap-25">
                    ${execMode === "gui_observe" ? `
                    <div class="tool-exec-mode-guide is-gui">
                        <div class="tool-exec-mode-head">
                            <span class="tool-exec-mode-dot is-gui"></span>
                            <strong>纯 GUI 观测模式 · 无需填写 CLI 参数</strong>
                        </div>
                        <div class="tool-exec-mode-desc">
                            以桌面客户端窗口启动，通过进程存活与日志追踪执行状态。
                        </div>
                    </div>
                    <div>
                        <label class="tool-card-mini-title">GUI 附加启动参数 (选填)</label>
                        <input id="tool_gui_args_${tool.id}" class="input font-mono tool-cli-args-input" value="${escapeHtml(tool.gui_args || '')}" placeholder="通常留空">
                    </div>` : `
                    ${execMode === "config_driven" ? `
                    <div class="tool-exec-mode-guide is-config">
                        <div class="tool-exec-mode-head">
                            <span class="tool-exec-mode-dot is-config"></span>
                            <strong>配置文件驱动 · 参数通常留空</strong>
                        </div>
                        <div class="tool-exec-mode-desc">
                            任务行为由工具本地配置文件决定。
                        </div>
                    </div>` : ""}
                    <div>
                        <div class="flex-between flex-wrap gap-1 u-mb-1">
                            <label class="tool-card-mini-title">${execMode === "config_driven" ? "附加命令行参数 (可选)" : "命令行参数"}</label>
                            <div class="flex flex-wrap gap-1" id="tool_cli_presets_${tool.id}"></div>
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
                        <div class="flex-between u-mb-15">
                            <div class="text-sub-xs-bold">参数对照表</div>
                            <button type="button" class="btn btn-sm btn-2xs" onclick="refreshCliOptionsForTool('${tool.id}')">刷新</button>
                        </div>
                        <div id="tool_cli_checklist_${tool.id}" class="cli-options-checklist">
                            <div class="text-sub-xs-p">载入中...</div>
                        </div>
                    </div>` : ""}

                    ${showSandboxStrip ? `
                    <div class="tool-cfg-seq-strip ${(hasCardSeqPreset || hasBlackboxProfile) ? 'is-preset-active' : ''}">
                        <div class="tool-cfg-seq-info">
                            <div class="tool-cfg-seq-title-row">
                                <span class="tool-cfg-seq-label">运行配置沙盒预设</span>
                                ${hasBlackboxProfile
                                    ? `<span class="tag tag-primary adapter-tag-sm">黑盒模板 ${tool.blackbox_profile_files.length} 个文件</span>`
                                    : (hasCardSeqPreset
                                        ? `<span class="tag tag-primary adapter-tag-sm">本卡序列 ${cardSeqEnabledCnt}/${tool.task_overrides.length}</span>`
                                        : `<span class="tag adapter-tag-sm">跟随工具配置</span>`)}
                            </div>
                            <span class="tool-cfg-seq-hint">${hasBlackboxProfile
                                ? "运行前临时替换为黑盒模板，结束后自动还原"
                                : (hasCardSeqPreset
                                    ? `运行前临时覆写任务序列${tool.config_instance_id ? ` (实例: ${escapeHtml(tool.config_instance_id)})` : ""}，结束后自动还原`
                                    : (adSummary?.has_task_sequence
                                        ? "配置本卡独立任务序列或黑盒模板（不改动原文件）"
                                        : "捕获当前配置文件为运行模板，结束后自动还原"))}</span>
                        </div>
                        <div class="tool-cfg-seq-actions">
                            ${hasBlackboxProfile
                                ? `<button type="button" class="btn btn-sm" onclick="clearToolBlackboxProfile('${escapeHtml(tool.id)}', false)" title="清除本卡黑盒模板，恢复跟随工具本地配置">清除</button>`
                                : (hasCardSeqPreset
                                    ? `<button type="button" class="btn btn-sm" onclick="clearToolCardPresetOverride('${escapeHtml(tool.id)}', false)" title="清除本卡预设，恢复跟随工具本地配置">清除</button>`
                                    : "")}
                            <button type="button" class="btn btn-sm ${(hasCardSeqPreset || hasBlackboxProfile) ? 'btn-primary' : ''}" onclick="openToolConfigModal('${escapeHtml(tool.id)}')">${ICONS.listChecks}<span>${hasBlackboxProfile ? '管理黑盒模板' : (hasCardSeqPreset ? '编辑沙盒预设' : (adSummary?.has_task_sequence ? '配置任务序列' : '黑盒配置模板'))}</span></button>
                        </div>
                    </div>` : ""}
                </div>
            </div>`;
}

export function buildToolWatchdogSectionHtml(tool, ctx) {
    const {
        wdSubId, wdCollapsed, wdEnabled, wdMax, wdIdle, wdMinRt, wdRetries,
        wdRetryGame, wdMonGame, wdLogEv, wdBlockMode, wdRestartGrace,
        wdResident, wdGameExitDone, wdBlockedKws, wdPolicy, ruleSummaryText,
    } = ctx;
    const ruleTooltip = escapeHtml(ruleSummaryText || "");
    return `
            <div id="${wdSubId}" class="collapsible-sub ${wdCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${wdSubId}')" title="${ruleTooltip}">
                    <div class="flex-row gap-sm">
                        ${ICONS.chevron}
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                        <span>监控与自愈 (Watchdog)</span>
                    </div>
                    <span id="wd_badge_${tool.id}" class="tag ${wdEnabled ? 'tag-active' : ''}" title="${ruleTooltip}">${wdEnabled ? `${wdMax}m/${wdIdle}m · 重试${wdRetries}次` : '未启用'}</span>
                </div>
                <div class="collapsible-sub-body flex-col gap-2">
                    <div class="wd-master-bar">
                        <label class="wd-master-switch">
                            <input type="checkbox" class="gab-switch" id="tool_wd_enabled_${tool.id}" ${wdEnabled ? 'checked' : ''} onchange="onWatchdogMasterToggle('${tool.id}')">
                            <span>启用监控与自愈</span>
                        </label>
                        <span id="wd_master_hint_${tool.id}" class="wd-master-hint">${wdEnabled ? '全天候守护运行中' : '已停用，脚本不受限运行'}</span>
                    </div>

                    <div id="wd_sections_${tool.id}" class="wd-sections-container ${wdEnabled ? '' : 'is-disabled'}">
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">01</span> 监控采集</span>
                                <span class="wd-field-unit">输入源</span>
                            </div>
                            <div class="wd-grid-2">
                                <div class="wd-switch-row">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_mon_game_${tool.id}" ${wdMonGame ? 'checked' : ''} onchange="onWatchdogMonGameToggle('${tool.id}')">
                                        <span>游戏进程存活感知</span>
                                    </label>
                                </div>
                                <div class="wd-switch-row">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_log_ev_${tool.id}" ${wdLogEv ? 'checked' : ''} onchange="onWatchdogLogEvToggle('${tool.id}')">
                                        <span>终端与日志事件监听</span>
                                    </label>
                                </div>
                            </div>
                        </div>

                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">02</span> 判定规则</span>
                                <span class="wd-field-unit">匹配状态结论</span>
                            </div>
                            <div class="flex-col gap-25">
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

                                <div class="wd-grid-2 items-end">
                                    <div id="wrap_wd_liveness_${tool.id}" class="${wdMonGame ? '' : 'is-dimmed'}">
                                        <label class="wd-field-label"><span>重启允许宽限</span><span class="wd-field-unit">秒</span></label>
                                        <input type="number" id="tool_wd_restart_grace_${tool.id}" class="input input-sm" value="${wdRestartGrace}" min="15" max="300" ${wdMonGame ? '' : 'disabled'}>
                                    </div>
                                    <div id="wrap_wd_semantic_mode_${tool.id}" class="${wdLogEv ? '' : 'is-dimmed'}">
                                        <label class="wd-field-label"><span>阻塞处置模式</span></label>
                                        <div class="tactical-pill-group" id="group_wd_block_mode_${tool.id}" data-val="${wdBlockMode}">
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'idle_confirm' ? 'active' : ''}" data-val="idle_confirm" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'idle_confirm');">停滞12秒介入</button>
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'soft_alert' ? 'active' : ''}" data-val="soft_alert" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'soft_alert');">仅事后告警</button>
                                        </div>
                                    </div>
                                </div>

                                <div id="wrap_wd_semantic_${tool.id}" class="${wdLogEv ? '' : 'is-dimmed'}">
                                    <label class="wd-field-label"><span>阻塞关键词</span><span class="wd-field-unit">逗号分隔</span></label>
                                    <input id="tool_wd_blocked_kws_${tool.id}" class="input ctrl-sm rounded-sm" value="${escapeHtml(wdBlockedKws)}" placeholder="连接已断开, 账号被顶下线, 致命错误" ${wdLogEv ? '' : 'disabled'}>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <div class="flex-col gap-2">
                                <div class="wd-section-lead green">● 顺利完成判定</div>
                                <div class="wd-grid-2">
                                    <div class="wd-switch-row ${wdMonGame ? '' : 'is-dimmed'}" id="wrap_wd_game_exit_done_${tool.id}">
                                        <label class="wd-switch-inline">
                                            <input type="checkbox" class="gab-switch" id="tool_wd_game_exit_done_${tool.id}" ${wdGameExitDone ? 'checked' : ''} ${wdMonGame ? '' : 'disabled'}>
                                            <span>游戏退出且脚本静默即视为完成</span>
                                        </label>
                                    </div>
                                    <div class="wd-note-inline">
                                        <span>日志输出完成信号 (All tasks completed / 退出码0)</span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">03</span> 响应动作</span>
                                <span class="wd-field-unit">处置与调度</span>
                            </div>
                            <div class="flex-col gap-25">
                                <div class="wd-section-lead red">● 异常卡死时处置</div>
                                <div class="wd-grid-2">
                                    <div>
                                        <label class="wd-field-label"><span>自动重试次数</span><span class="wd-field-unit">0~5次 (0不重试)</span></label>
                                        <input type="number" id="tool_wd_retries_${tool.id}" class="input input-sm" value="${wdRetries}" min="0" max="5" oninput="onWatchdogRetriesChange('${tool.id}'); refreshToolSummaryLive('${tool.id}');">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>重试环境处置</span><span id="hint_wd_retry_${tool.id}" class="wd-field-unit ${wdRetries > 0 ? 'is-active-hint' : ''}">${wdRetries > 0 ? '生效中' : '重试=0时不生效'}</span></label>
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

                            <div class="flex-col gap-sm">
                                <div class="wd-section-lead green">● 顺利完成时收尾</div>
                                <div class="wd-switch-row">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" class="gab-switch" id="tool_wd_resident_${tool.id}" ${wdResident ? 'checked' : ''}>
                                        <span>常驻保留窗口 (完成后不退出进程，保留界面供人工操作)</span>
                                    </label>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;
}

export function buildToolPathsMetaUpdateHtml(tool, ctx) {
    const { pathsSubId, pathsCollapsed, metaSubId, metaCollapsed, updateSubId, updateCollapsed, up, gameSelectHtml, hasGithubRepo, remoteLinkTitle, latestVerText } = ctx;
    return `
            <div id="${pathsSubId}" class="collapsible-sub ${pathsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${pathsSubId}')">
                    <div class="flex-row gap-sm">
                        ${ICONS.chevron}
                        ${ICONS.folder}
                        <span>路径设置</span>
                    </div>
                    <span class="tag">${tool.root_dir ? "已绑定" : "未绑定"}</span>
                </div>
                <div class="collapsible-sub-body flex-col gap-25">
                    <div>
                        <label class="form-field-caption">安装根目录</label>
                        <div class="input-group">
                            <input id="tool_root_dir_${tool.id}" class="input ctrl-sm" value="${escapeHtml(tool.root_dir || '')}" placeholder="如 D:\\Tools\\MyScript">
                            <button class="btn-icon ctrl-sm-square" onclick="pickFolderForField('tool_root_dir_${tool.id}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>

                    <div class="grid-cols-2">
                        <div>
                            <label class="form-field-caption">执行程序 (CLI)</label>
                            <div class="input-group">
                                <input id="tool_cli_path_${tool.id}" class="input ctrl-sm" value="${escapeHtml(tool.cli_exec_path || '')}" placeholder="run.py / script.exe">
                                <button class="btn-icon ctrl-sm-square" data-field="tool_cli_path_${escapeHtml(tool.id)}" data-init-dir="${escapeHtml(tool.root_dir || '')}" onclick="pickFileFromBtn(this)" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label class="form-field-caption">前端程序 (GUI)</label>
                            <div class="input-group">
                                <input id="tool_gui_path_${tool.id}" class="input ctrl-sm" value="${escapeHtml(tool.gui_exec_path || '')}" placeholder="gui.exe (选填)">
                                <button class="btn-icon ctrl-sm-square" data-field="tool_gui_path_${escapeHtml(tool.id)}" data-init-dir="${escapeHtml(tool.root_dir || '')}" onclick="pickFileFromBtn(this)" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label class="form-field-caption">外部日志路径 (选填，留空则用控制台流)</label>
                        <div class="input-group">
                            <input id="tool_ext_log_${tool.id}" class="input ctrl-sm" value="${escapeHtml(tool.external_log_path || '')}" placeholder="如 .log/log.txt">
                            <button class="btn-icon ctrl-sm-square" data-field="tool_ext_log_${escapeHtml(tool.id)}" data-init-dir="${escapeHtml(tool.root_dir || '')}" onclick="pickFileFromBtn(this)" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>
                </div>
            </div>

            <div id="${metaSubId}" class="collapsible-sub ${metaCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${metaSubId}')">
                    <div class="flex-row gap-sm">
                        ${ICONS.chevron}
                        ${ICONS.settings}
                        <span>基础属性</span>
                    </div>
                    <span class="tag">属性</span>
                </div>
                <div class="collapsible-sub-body grid-cols-2">
                    <div>
                        <label class="form-field-caption">工具名称</label>
                        <input id="tool_name_${tool.id}" class="input ctrl-sm" value="${escapeHtml(tool.name || '')}">
                    </div>
                    <div>
                        <label class="form-field-caption">所属游戏</label>
                        ${gameSelectHtml}
                    </div>
                    <div class="u-col-span-full">
                        <label class="form-field-caption">GitHub 仓库</label>
                        <input id="tool_repo_${tool.id}" class="input ctrl-sm" value="${escapeHtml(up.github_repo || '')}" placeholder="owner/repo">
                    </div>
                    <div class="u-col-span-full">
                        <label class="form-field-caption">Web 地址 (可选)</label>
                        <input id="tool_web_url_${tool.id}" class="input input-sm" value="${escapeHtml(tool.web_ui_url || '')}" placeholder="http://127.0.0.1:8080">
                    </div>
                </div>
            </div>

            <div id="${updateSubId}" class="collapsible-sub ${updateCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${updateSubId}')">
                    <div class="flex-row gap-sm">
                        ${ICONS.chevron}
                        ${ICONS.download}
                        <span>版本更新</span>
                    </div>
                    <div class="flex-row gap-sm">
                        <span id="tool_upd_tag_ver_${tool.id}" class="tag">本地: ${escapeHtml(up.current_version || "未知")}</span>
                        <span class="tag">最新: ${escapeHtml(up.latest_version || "未检测")}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body flex-between flex-wrap gap-25">
                    <div class="text-muted-sm lh-relaxed">
                        <div>本地：<b id="tool_upd_body_ver_${tool.id}" class="tool-local-ver-text">${escapeHtml(up.current_version || "未知")}</b> · 最新：<button type="button" class="tool-remote-ver-link ${hasGithubRepo ? '' : 'is-unconfigured'}" onclick="openToolGithubVersion('${tool.id}')" title="${escapeHtml(remoteLinkTitle)}"><span>${escapeHtml(latestVerText)}</span>${ICONS.externalLink}</button></div>
                    </div>
                    <div class="flex-row gap-2">
                        <span class="tool-save-hint" id="tool_upd_status_${tool.id}"></span>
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
            </div>`;
}
