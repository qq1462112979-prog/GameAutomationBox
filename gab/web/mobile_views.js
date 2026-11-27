// GameAutomationBox (GAB) - 移动控制台页面渲染（总览、游戏工具、驾驶舱与进程）
import {
    escapeHtml,
    fmtSecClock,
    mApiCall,
    mSession,
    mState,
    mobileHooks,
    showMobileToast,
} from "./js/mobile_state.js";
import { buildGameIconUrl } from "./js/shared/formatters.js";
import {
    renderMobileAnomalies,
    renderMobileHistory,
    renderMobileLogs,
    renderMobileSchedules,
    scrollMobileLogsToBottom,
    showMobileConfirm,
    syncMobileStdinTargetLabel,
} from "./mobile_panels.js";

// -------------------------------------------------------------------------
// 页面与标签切换
// -------------------------------------------------------------------------
export function switchMobilePage(page) {
    mSession.activePage = page;
    document.querySelectorAll(".m-page").forEach(p => p.classList.toggle("active", p.id === `mpage-${page}`));
    document.querySelectorAll(".m-nav-btn").forEach(b => b.classList.toggle("active", b.getAttribute("data-mpage") === page));
    if (page === "processes") {
        mobileHooks.mobileRefreshProcesses();
    } else if (page === "terminal") {
        scrollMobileLogsToBottom();
    }
}

export function switchTerminalSubtab(tab) {
    mSession.activeTermSubtab = tab;
    ["logs", "anomalies", "history"].forEach(t => {
        document.getElementById(`mTermTab_${t}`)?.classList.toggle("active", t === tab);
        document.getElementById(`mTermPanel_${t}`)?.classList.toggle("active", t === tab);
    });
    if (tab === "logs") scrollMobileLogsToBottom();
}

export function jumpToTerminalSubtab(tab) {
    switchMobilePage("terminal");
    switchTerminalSubtab(tab);
}

// -------------------------------------------------------------------------
// 全局渲染
// -------------------------------------------------------------------------
export function renderAllMobile() {
    renderMobileOverviewDynamic();
    renderMobileGamesAndTools();
    renderMobileCockpit();
    renderMobileProcessList();
    renderMobileLogs();
    renderMobileAnomalies();
    renderMobileHistory();
    renderMobileSchedules();
    renderShutdownBanner();
    syncMobileStdinTargetLabel();
}

export function startShutdownCountdownLoop() {
    if (mSession.shutdownTickTimer) return;
    mSession.shutdownTickTimer = setInterval(() => {
        if (mState.shutdown_remaining_seconds > 0) {
            mState.shutdown_remaining_seconds = Math.max(0, mState.shutdown_remaining_seconds - 1);
            renderShutdownBanner();
        }
    }, 1000);
}

export function renderShutdownBanner() {
    const banner = document.getElementById("mShutdownBanner");
    const txt = document.getElementById("mShutdownText");
    if (!banner || !txt) return;
    const rem = Number(mState.shutdown_remaining_seconds || 0);
    if (rem > 0) {
        banner.style.display = "flex";
        txt.textContent = `电脑将在 ${rem} 秒后自动关机`;
    } else {
        banner.style.display = "none";
    }
}

export async function cancelShutdownFromMobile() {
    try {
        const res = await mApiCall("/api/system/cancel-shutdown", "POST");
        mState.shutdown_remaining_seconds = 0;
        renderShutdownBanner();
        showMobileToast(res.message || "已取消系统关机", "#10b981");
    } catch (e) {
        showMobileToast("取消关机失败: " + e.message, "#ef4444");
    }
}

function getMainQueue() {
    const queues = mState.config.queues || [];
    if (queues.length > 0) return queues[0];
    return { id: "queue_daily_main", name: "日常任务序列", steps: [] };
}

function getMobileTaskItems() {
    return Object.values(mState.running_tools || {}).filter(it => it?.run_kind !== "service");
}

export function renderMobileOverviewDynamic() {
    const tools = mState.config.tools || [];
    const taskItems = getMobileTaskItems();
    const runCount = taskItems.length;
    const activeScheds = (mState.config.schedules || []).filter(s => s.enabled).length;
    const anomCount = (mState.anomalies || []).length;

    const elRun = document.getElementById("mStatRunning");
    if (elRun) {
        elRun.textContent = runCount;
        elRun.style.color = runCount > 0 ? "var(--c-active)" : "var(--text-primary)";
    }
    const elTools = document.getElementById("mStatTools");
    if (elTools) elTools.textContent = tools.length;
    const elSched = document.getElementById("mStatSchedules");
    if (elSched) elSched.textContent = activeScheds;
    const elAnom = document.getElementById("mStatAnomalies");
    if (elAnom) {
        elAnom.textContent = anomCount;
        elAnom.style.color = anomCount > 0 ? "var(--c-danger)" : "var(--text-primary)";
    }

    const navRunBadge = document.getElementById("mNavRunBadge");
    if (navRunBadge) {
        navRunBadge.style.display = runCount > 0 ? "inline-flex" : "none";
        navRunBadge.textContent = runCount;
    }
    const navAnomBadge = document.getElementById("mNavAnomBadge");
    if (navAnomBadge) {
        navAnomBadge.style.display = anomCount > 0 ? "inline-flex" : "none";
        navAnomBadge.textContent = anomCount;
    }
    const tabAnom = document.getElementById("mTabAnomCount");
    if (tabAnom) tabAnom.textContent = anomCount;

    const qState = mState.queue_state || { running: false };
    const anyActive = runCount > 0 || qState.running;

    const termStopBtn = document.getElementById("mBtnTermStop");
    if (termStopBtn) termStopBtn.style.display = anyActive ? "inline-flex" : "none";

    // 运行中快速控制卡片
    const activeCard = document.getElementById("mActiveRunSummary");
    if (activeCard) {
        if (anyActive) {
            const names = taskItems.map(i => `${i.tool_name} (${fmtClock(i.elapsed_seconds)})`).join(" · ");
            activeCard.style.display = "block";
            activeCard.innerHTML = `
                <div class="m-row-between">
                    <div class="u-min-w-0">
                        <div class="m-card-title m-icon-active">任务正在执行</div>
                        <div class="m-sub-text m-mt-1">${escapeHtml(names || qState.queue_name || "序列运行中")}</div>
                    </div>
                    <div class="m-inline-actions">
                        <button class="m-btn m-btn-xs" onclick="switchMobilePage('terminal')">看日志</button>
                        <button class="m-btn m-btn-danger m-btn-xs" onclick="mobileStopAnyActive()">紧急停止</button>
                    </div>
                </div>`;
        } else {
            activeCard.style.display = "none";
        }
    }

    // 渲染主序列状态
    const q = getMainQueue();
    const qTitle = document.getElementById("mQueueTitle");
    if (qTitle) qTitle.textContent = q.name || "日常任务序列";

    const qBadge = document.getElementById("mQueueBadge");
    if (qBadge) {
        if (qState.running && Number(qState.wait_remaining_seconds || 0) > 0) {
            qBadge.className = "m-tag primary";
            qBadge.textContent = `步间等待 ${qState.wait_remaining_seconds}s`;
        } else if (qState.running) {
            qBadge.className = "m-tag active";
            qBadge.textContent = `执行中 ${(qState.current_step_index || 0) + 1}/${qState.total_steps || 1}`;
        } else {
            qBadge.className = "m-tag";
            qBadge.textContent = "空闲待命";
        }
    }

    const btnStart = document.getElementById("mBtnQueueStart");
    const btnDry = document.getElementById("mBtnQueueDry");
    const btnStop = document.getElementById("mBtnQueueStop");
    if (btnStart) btnStart.style.display = qState.running ? "none" : "inline-flex";
    if (btnDry) btnDry.style.display = qState.running ? "none" : "inline-flex";
    if (btnStop) btnStop.style.display = qState.running ? "inline-flex" : "none";

    const stepsBar = document.getElementById("mQueueStepsBar");
    if (stepsBar) {
        const steps = q.steps || [];
        const results = qState.step_results || [];
        if (steps.length === 0) {
            stepsBar.innerHTML = `<span class="m-sub-text">暂无步骤，请在电脑端编排序列。</span>`;
        } else {
            stepsBar.innerHTML = steps.map((st, idx) => {
                const tool = tools.find(t => t.id === st.tool_id);
                const tName = tool ? tool.name : st.tool_id;
                const r = results.find(x => x.step_id === st.step_id);
                let cls = st.enabled ? "" : "disabled";
                if (r?.status === "running") cls = "running";
                else if (r?.status === "completed") cls = "done";
                else if (r?.status === "failed" || r?.status === "stuck") cls = "failed";
                return `<span class="m-step-chip ${cls}">${idx + 1}. ${escapeHtml(tName)}</span>`;
            }).join("");
        }
    }

    const editorEl = document.getElementById("mQueueStepsEditor");
    if (editorEl) {
        editorEl.style.display = mSession.stepEditorOpen ? "flex" : "none";
        if (mSession.stepEditorOpen) {
            const steps = q.steps || [];
            editorEl.innerHTML = steps.map((st, idx) => {
                const tool = tools.find(t => t.id === st.tool_id);
                const tName = tool ? tool.name : st.tool_id;
                const isPreset = (st.param_mode !== "custom");
                const argsLabel = isPreset ? "脚本库预设" : (st.override_args ? `自定义: ${st.override_args}` : "自定义(空)");
                return `
                <div class="m-step-edit-row">
                    <div class="u-min-w-0">
                        <div class="m-label-sm">${idx + 1}. ${escapeHtml(tName)}</div>
                        <div class="m-sub-text m-text-xs">
                            <span class="${isPreset ? "m-text-ok" : "m-text-info"} u-fw-600">${escapeHtml(argsLabel)}</span> · 等待 ${st.wait_after_seconds || 0}s
                        </div>
                    </div>
                    <label class="m-switch">
                        <input type="checkbox" ${st.enabled ? "checked" : ""} onchange="toggleMobileQueueStep(${idx}, this.checked)">
                        <span class="m-switch-slider"></span>
                    </label>
                </div>`;
            }).join("");
        }
    }
}

export function toggleMobileStepEditor() {
    mSession.stepEditorOpen = !mSession.stepEditorOpen;
    const btnTxt = document.getElementById("mStepEditorBtnText");
    if (btnTxt) btnTxt.textContent = mSession.stepEditorOpen ? "收起步骤" : "步骤管理";
    renderMobileOverviewDynamic();
}

export async function toggleMobileQueueStep(idx, enabled) {
    const q = getMainQueue();
    if (!q.steps || !q.steps[idx]) return;
    q.steps[idx].enabled = Boolean(enabled);
    try {
        await mApiCall("/api/queues", "POST", q);
        renderMobileOverviewDynamic();
        showMobileToast("序列步骤已保存", "#10b981");
    } catch (e) {
        showMobileToast("保存步骤失败: " + e.message, "#ef4444");
    }
}

export async function mobileStartQueue(dryRun) {
    try {
        const q = getMainQueue();
        await mApiCall("/api/queues", "POST", q);
        const res = await mApiCall(`/api/queues/${encodeURIComponent(q.id)}/start?dry_run=${dryRun}`, "POST");
        if (res.success) {
            showMobileToast(dryRun ? "已启动沙盒演练序列" : (res.message || "序列已启动"), "#10b981");
            mobileHooks.manualRefreshAll();
        } else {
            showMobileToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showMobileToast("启动序列失败: " + e.message, "#ef4444");
    }
}

export async function mobileStopQueue() {
    const ok = await showMobileConfirm("强制终止任务序列", "将中断当前步骤并清理关联的游戏与模拟器进程，确认继续？", "确认终止");
    if (!ok) return;
    try {
        const res = await mApiCall("/api/queues/stop", "POST");
        showMobileToast(res.message || "已终止任务序列", "#ef4444");
        mobileHooks.manualRefreshAll();
    } catch (e) {
        showMobileToast(e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 游戏与脚本快捷控台
// -------------------------------------------------------------------------
function getGameAvatarSrc(game) {
    const execPath = (game?.game_exec_path || "").trim();
    const androidPkg = (game?.android_package || "").trim();
    const emuDir = (game?.emulator_dir || "").trim();
    if (execPath || androidPkg) {
        return buildGameIconUrl(execPath, androidPkg, emuDir, 64);
    }
    return "";
}

export function renderMobileGamesAndTools() {
    const container = document.getElementById("mGamesToolsContainer");
    if (!container) return;

    const games = mState.config.games || [];
    const tools = mState.config.tools || [];
    const runningMap = mState.running_tools || {};

    if (tools.length === 0) {
        container.innerHTML = `<div class="m-card"><div class="m-sub-text">暂无已配置的脚本工具，请先在电脑端 GAB 导入。</div></div>`;
        return;
    }

    const groups = [];
    const usedToolIds = new Set();
    for (const g of games) {
        const inner = tools.filter(t => t.game_id === g.id);
        inner.forEach(t => usedToolIds.add(t.id));
        if (inner.length > 0) groups.push({ game: g, tools: inner });
    }
    const orphanTools = tools.filter(t => !usedToolIds.has(t.id));
    if (orphanTools.length > 0) {
        groups.push({ game: { id: "_other", name: "未归类脚本", platform: "pc", icon_key: "generic" }, tools: orphanTools });
    }

    container.innerHTML = groups.map(({ game, tools: innerTools }) => {
        const avatarSrc = getGameAvatarSrc(game, innerTools);
        const fallbackSrc = getGameFallbackAvatarSrc(game, innerTools);
        const onErrorAttr = fallbackSrc && fallbackSrc !== avatarSrc
            ? `onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${fallbackSrc}';}else{this.style.display='none';}"`
            : `onerror="this.style.display='none'"`;
        const avatarHtml = avatarSrc
            ? `<img class="m-game-avatar" src="${avatarSrc}" alt="" ${onErrorAttr}>`
            : "";
        const platTag = game.platform === "emulator" ? "模拟器" : "PC 客户端";

        const toolsHtml = innerTools.map(tool => {
            const runItem = runningMap[tool.id];
            const isRun = Boolean(runItem);
            const isService = runItem?.run_kind === "service";
            const statusTag = isRun
                ? (isService ? `<span class="m-tag primary">Web 托管</span>` : `<span class="m-tag active">运行中</span>`)
                : `<span class="m-tag">${escapeHtml(tool.last_status || "idle")}</span>`;

            return `
            <div class="m-tool-item ${isRun ? "is-running" : ""}">
                <div class="m-tool-head">
                    <span class="m-tool-name">${escapeHtml(tool.name)}</span>
                    ${statusTag}
                </div>
                <div class="m-btn-row">
                    ${isRun ? (isService ? `
                        <button class="m-btn m-btn-danger m-btn-sm m-flex-1" onclick="mobileStopWebService('${escapeHtml(tool.id)}')">停服</button>
                    ` : `
                        <button class="m-btn m-btn-danger m-btn-sm m-flex-1" onclick="mobileStopTool('${escapeHtml(tool.id)}')">强制终止脚本</button>
                    `) : `
                        <button class="m-btn m-btn-primary m-btn-sm m-flex-1" onclick="mobileRunTool('${escapeHtml(tool.id)}', false)">立即运行</button>
                        <button class="m-btn m-btn-sm" onclick="mobileRunTool('${escapeHtml(tool.id)}', true)">演练</button>
                    `}
                </div>
            </div>`;
        }).join("");

        return `
        <div class="m-game-card">
            <div class="m-game-header">
                <div class="m-game-title-group">
                    ${avatarHtml}
                    <span class="m-title-lg">${escapeHtml(game.name)}</span>
                </div>
                <span class="m-tag">${platTag}</span>
            </div>
            ${toolsHtml}
        </div>`;
    }).join("");
}

export async function mobileRunTool(toolId, dryRun) {
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(toolId)}/run`, "POST", {
            override_args: "",
            use_gui: false,
            dry_run: dryRun
        });
        showMobileToast(res.message || "已启动工具", res.success ? "#10b981" : "#ef4444");
        mobileHooks.manualRefreshAll();
    } catch (e) {
        showMobileToast("启动失败: " + e.message, "#ef4444");
    }
}

export async function mobileStopTool(toolId) {
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(toolId)}/stop`, "POST");
        showMobileToast(res.message || "已强制终止任务", "#ef4444");
        mobileHooks.manualRefreshAll();
    } catch (e) {
        showMobileToast("终止失败: " + e.message, "#ef4444");
    }
}

export async function mobileStopWebService(toolId) {
    try {
        const res = await mApiCall(`/api/tools/${encodeURIComponent(toolId)}/stop-web-service`, "POST");
        showMobileToast(res.message || "已停止托管 Web 服务", "#ef4444");
        mobileHooks.manualRefreshAll();
    } catch (e) {
        showMobileToast("停服失败: " + e.message, "#ef4444");
    }
}

export async function mobileStopAnyActive() {
    const qState = mState.queue_state || {};
    if (qState.running) {
        await mobileStopQueue();
        return;
    }
    const ids = getMobileTaskItems().map(it => it.tool_id).filter(Boolean);
    if (ids.length === 0) {
        showMobileToast("当前没有运行中的任务", "#3b82f6");
        return;
    }
    const ok = await showMobileConfirm("终止运行中任务", "确定强制停止当前所有正在执行的自动化脚本及关联游戏进程吗？", "强制终止");
    if (!ok) return;
    for (const id of ids) {
        await mobileStopTool(id);
    }
}

export async function mobileKillAllGames() {
    const ok = await showMobileConfirm("一键清理全部进程", "将强行关闭电脑上全部关联的模拟器与游戏客户端进程，确认继续？", "全部清理");
    if (!ok) return;
    try {
        const res = await mApiCall("/api/system/kill-all-games", "POST", {});
        showMobileToast(res.message || "已清理所有相关进程", "#10b981");
        mobileHooks.mobileRefreshProcesses();
    } catch (e) {
        showMobileToast("清理失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 进程与运行态监测页面
// -------------------------------------------------------------------------
export function renderMobileCockpit() {
    const listEl = document.getElementById("mCockpitList");
    const badgeEl = document.getElementById("mCockpitBadge");
    if (!listEl) return;
    const items = Object.values(mState.running_tools || {});
    const taskItems = items.filter(it => it?.run_kind !== "service");
    const serviceItems = items.filter(it => it?.run_kind === "service");

    if (badgeEl) {
        if (taskItems.length > 0) {
            badgeEl.textContent = `${taskItems.length} 运行中`;
            badgeEl.className = "m-tag active";
        } else if (serviceItems.length > 0) {
            badgeEl.textContent = `${serviceItems.length} 服务托管`;
            badgeEl.className = "m-tag primary";
        } else {
            badgeEl.textContent = "待命";
            badgeEl.className = "m-tag";
        }
    }

    if (items.length === 0) {
        listEl.innerHTML = `<div class="m-sub-text">暂无正在运行的脚本任务。</div>`;
        return;
    }

    listEl.innerHTML = items.map(item => {
        const isService = item.run_kind === "service";
        const elapsed = Number(item.elapsed_seconds || 0);
        const idle = Number(item.idle_seconds || 0);
        const maxDur = Number(item.max_duration_seconds || 0);
        const maxIdle = Number(item.log_idle_limit_seconds || 0);
        const durPct = maxDur > 0 ? Math.min(100, Math.round((elapsed / maxDur) * 100)) : 0;
        const idlePct = maxIdle > 0 ? Math.min(100, Math.round((idle / maxIdle) * 100)) : 0;
        const durCls = durPct >= 85 ? "danger" : (durPct >= 65 ? "warn" : "");
        const idleCls = idlePct >= 80 ? "danger" : (idlePct >= 50 ? "warn" : "");
        let gameTag = isService
            ? `<span class="m-tag primary">Web 托管</span>`
            : `<span class="m-tag">${escapeHtml(item.game_status_label || "未绑进程")}</span>`;
        if (!isService) {
            if (item.game_status_label === "重启/重连中" || item.game_status_label === "收尾确认中") {
                gameTag = `<span class="m-tag m-tag-warn">${escapeHtml(item.game_status_label)}</span>`;
            } else if (item.game_alive === true || item.game_status_label === "已完成" || item.game_status_label === "收尾中") {
                gameTag = `<span class="m-tag active">${escapeHtml(item.game_status_label || "游戏在线")}</span>`;
            } else if (item.game_alive === false) {
                gameTag = `<span class="m-tag danger">${escapeHtml(item.game_status_label || "游戏离线")}</span>`;
            }
        }
        const stopBtn = isService
            ? `<button class="m-btn m-btn-danger m-btn-xs" onclick="mobileStopWebService('${escapeHtml(item.tool_id)}')">停服</button>`
            : `<button class="m-btn m-btn-danger m-btn-xs" onclick="mobileStopTool('${escapeHtml(item.tool_id)}')">终止</button>`;

        return `
        <div class="m-cockpit-item">
            <div class="m-row-between m-mb-2">
                <div class="m-flex-row-wrap">
                    <span class="m-title-md">${escapeHtml(item.tool_name)}</span>
                    ${gameTag}
                </div>
                ${stopBtn}
            </div>
            <div class="m-sub-text m-text-xs">
                PID: ${item.pid || "-"} · 模式: ${escapeHtml(item.mode_label || "直连")} · 已跑 ${fmtClock(elapsed)}${maxDur > 0 ? " / " + fmtClock(maxDur) : ""}
            </div>
            ${maxDur > 0 ? `<div class="m-meter-track"><div class="m-meter-fill ${durCls}" style="width:${durPct}%;"></div></div>` : ""}
            ${maxIdle > 0 ? `
                <div class="m-sub-text m-note-xs">日志静默: ${fmtClock(idle)} / ${fmtClock(maxIdle)}</div>
                <div class="m-meter-track"><div class="m-meter-fill ${idleCls}" style="width:${idlePct}%;"></div></div>
            ` : ""}
        </div>`;
    }).join("");
}

export function renderMobileProcessList() {
    const container = document.getElementById("mProcessList");
    const totalTag = document.getElementById("mProcTotalTag");
    if (!container) return;

    const d = mSession.processData;
    if (!d) {
        container.innerHTML = `<div class="m-sub-text">正在扫描系统进程...</div>`;
        return;
    }

    const all = [
        ...(d.emulators || []).map(p => ({ ...p, cat: "模拟器" })),
        ...(d.games || []).map(p => ({ ...p, cat: "游戏" })),
        ...(d.tools || []).map(p => ({ ...p, cat: "脚本" })),
        ...(d.others || []).map(p => ({ ...p, cat: "关联" }))
    ];

    if (totalTag) totalTag.textContent = `${all.length} 活跃`;

    if (all.length === 0) {
        container.innerHTML = `<div class="m-sub-text">当前未检测到活跃的模拟器、游戏或脚本进程。</div>`;
        return;
    }

    container.innerHTML = all.map(p => `
        <div class="m-proc-item">
            <div class="m-row-between">
                <div class="u-min-w-0">
                    <div class="m-flex-wrap">
                        <span class="m-title-sm">${escapeHtml(p.display_name || p.name)}</span>
                        <span class="m-tag primary">${escapeHtml(p.cat)}</span>
                    </div>
                    <div class="m-sub-text m-sub-xs">
                        ${escapeHtml(p.name)} · PID ${p.pid} · ${p.memory_mb || 0} MB · 运行 ${escapeHtml(p.uptime_str || p.uptime || "-")}
                    </div>
                </div>
                <button class="m-btn m-btn-danger m-btn-xs" data-pid="${Number(p.pid) || 0}" data-name="${escapeHtml(p.name || '')}" data-adb="${escapeHtml(p.adb_address || '')}" data-pkg="${escapeHtml(p.android_package || '')}" data-emu="${escapeHtml(p.emu_dir || '')}" onclick="mobileKillProcessFromBtn(this)">强杀</button>
            </div>
        </div>
    `).join("");
}

export function mobileKillProcessFromBtn(btn) {
    if (!btn) return;
    mobileKillSingleProcess(
        Number(btn.dataset.pid || 0),
        btn.dataset.name || "",
        btn.dataset.adb || "",
        btn.dataset.pkg || "",
        btn.dataset.emu || ""
    );
}

export async function mobileKillSingleProcess(pid, name, adbAddress = "", androidPackage = "", emuDir = "") {
    const isAdb = Boolean(adbAddress && androidPackage);
    const title = isAdb ? "终止模拟器内游戏" : "强杀进程";
    const msg = isAdb
        ? `确认通过 ADB 结束模拟器内游戏 ${androidPackage} (${adbAddress}) 吗？`
        : `确认终止进程 ${name} (PID: ${pid}) 吗？`;
    const ok = await showMobileConfirm(title, msg, isAdb ? "关闭游戏" : "强杀");
    if (!ok) return;
    try {
        const payload = isAdb
            ? { pid, name, adb_address: adbAddress, android_package: androidPackage, emu_dir: emuDir }
            : { pid, name };
        const res = await mApiCall("/api/system/kill-process", "POST", payload);
        showMobileToast(res.message || "已终止进程", "#10b981");
        mobileHooks.mobileRefreshProcesses();
    } catch (e) {
        showMobileToast("强杀失败: " + e.message, "#ef4444");
    }
}

