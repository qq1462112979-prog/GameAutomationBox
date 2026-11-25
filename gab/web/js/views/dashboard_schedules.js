// 定时触发计划与 Windows 任务计划同步视图
import { appState, isCollapsed } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog } from "../core/utils.js";
import { renderGabSelectHtml } from "../ui/select.js";
import { renderGabTimePickerHtml } from "../ui/timepicker.js";
import { ICONS } from "../ui/icons.js";
import { focusRightSection } from "./diagnostics.js";
import { getMainQueue, POST_ACTION_OPTIONS, ACTION_CONDITION_OPTIONS } from "./dashboard_pipeline.js";
import { prepareBackgroundLaunchForTask } from "./settings_modals.js";

export function setDashboardGridMode(mode) {
    const grid = document.getElementById("pipelineScheduleGrid");
    const btnCols = document.getElementById("btnDashLayoutCols");
    const btnStack = document.getElementById("btnDashLayoutStack");
    if (!grid) return;
    const isStack = mode === "stack";
    grid.classList.toggle("stacked-mode", isStack);
    if (btnCols && btnStack) {
        btnCols.className = !isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
        btnStack.className = isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
    }
}

export function buildScheduleStatusTagsHtml(s, runState) {
    const winSyncTag = s.sync_to_windows
        ? `<span class="tag sched-win-tag" title="已托管至 Windows 任务计划">Win 托管</span>`
        : "";
    const statusTag = s.enabled
        ? `<span class="tag tag-active">已启用</span>`
        : `<span class="tag">已停用</span>`;
    const runningTag = runState
        ? `<span class="tag tag-primary"><span class="live-dot-pulse"></span>${escapeHtml(runState.phase_label || "运行中")}</span>`
        : "";
    return `${winSyncTag}${runningTag}${statusTag}`;
}

export function buildScheduleLiveMetaHtml(runState) {
    if (!runState) return "";
    const detail = runState.current_tool_name
        ? `当前执行: ${runState.current_tool_name}`
        : (runState.phase_label || "正在执行中");
    return `<div class="sched-live-sub">● ${escapeHtml(detail)} (始于 ${escapeHtml(runState.started_at || "-")})</div>`;
}

export function buildScheduleRunActionHtml(schedId, runState) {
    const safeId = escapeHtml(schedId);
    if (runState) {
        return `<button class="btn-icon danger-active" onclick="stopRunningSchedule('${safeId}')" title="中止当前计划">${ICONS.stop}</button>`;
    }
    return `<button class="btn-icon" onclick="manuallyTriggerSchedule('${safeId}')" title="立即执行">${ICONS.play}</button>`;
}

export function syncScheduleRunningStates() {
    const schedules = appState.config.schedules || [];
    const schedStates = appState.schedule_states || {};
    schedules.forEach(s => {
        const boxEl = document.getElementById(`sched_box_${s.id}`);
        if (!boxEl) return;
        const runState = schedStates[s.id] || null;
        boxEl.classList.toggle("running", Boolean(runState));

        const badgeSlot = document.getElementById(`sched_run_badge_${s.id}`);
        if (badgeSlot) badgeSlot.innerHTML = buildScheduleStatusTagsHtml(s, runState);

        const metaSlot = document.getElementById(`sched_run_meta_${s.id}`);
        if (metaSlot) metaSlot.innerHTML = buildScheduleLiveMetaHtml(runState);

        const actionSlot = document.getElementById(`sched_run_action_${s.id}`);
        if (actionSlot) actionSlot.innerHTML = buildScheduleRunActionHtml(s.id, runState);
    });
}

export function renderSchedules() {
    const schedContainer = document.getElementById("schedulesContainer");
    if (!schedContainer) return;
    const schedules = appState.config.schedules || [];
    const queues = appState.config.queues || [];
    const tools = appState.config.tools || [];
    const schedStates = appState.schedule_states || {};

    const countTag = document.getElementById("scheduleCountTag");
    if (countTag) countTag.textContent = `${schedules.length} 项`;

    if (schedules.length === 0) {
        schedContainer.innerHTML = `<div class="sched-empty-box">暂无计划。</div>`;
        return;
    }

    const actionLabels = {
        none: "无动作",
        close_games: "关游戏与模拟器",
        close_gab_window: "关 GAB 窗口",
        exit_gab: "退出 GAB 服务",
        system_sleep: "电脑休眠",
        system_shutdown: "电脑关机"
    };
    const condLabels = {
        always: "无论成败",
        on_success: "仅成功",
        on_failure: "仅异常"
    };

    const targetOptions = [
        ...queues.map(q => ({
            value: `queue:${q.id}`,
            label: `[序列] ${q.name || "日常任务序列"}`
        })),
        ...tools.map(t => ({
            value: `tool:${t.id}`,
            label: `[脚本] ${t.name}`
        }))
    ];

    const modeOptions = [
        { value: "daily", label: "每日定时" },
        { value: "interval", label: "周期循环 (分)" }
    ];

    schedContainer.innerHTML = schedules.map((s, idx) => {
        const sDrawerKey = `sched_drawer_${s.id || idx}`;
        const sDrawerCollapsed = isCollapsed(sDrawerKey, false);
        const runState = schedStates[s.id] || null;
        const modeSummary = s.schedule_mode === "daily" ? `每日 ${escapeHtml(s.daily_time)}` : `每 ${s.interval_minutes} 分`;

        const actVal = s.post_action || "none";
        const condVal = s.action_condition || "always";
        const actionText = actionLabels[actVal] || "无动作";
        const condText = condLabels[condVal] || "无论成败";
        const isDangerous = actVal === "system_shutdown" || actVal === "exit_gab";
        const actionPill = (actVal && actVal !== "none")
            ? ` · 结束后：<b class="sched-action-accent ${isDangerous ? "is-danger" : ""}">${actionText} [${condText}]</b>`
            : "";

        const currentTargetKey = `${s.target_type || "queue"}:${s.target_id || "queue_daily_main"}`;
        let targetDisplayName = "日常任务序列";
        if (s.target_type === "tool") {
            const matchedTool = tools.find(t => t.id === s.target_id);
            targetDisplayName = matchedTool ? matchedTool.name : "单个脚本";
        } else {
            const matchedQueue = queues.find(q => q.id === s.target_id);
            if (matchedQueue) targetDisplayName = matchedQueue.name || "日常任务序列";
        }

        const targetSelHtml = renderGabSelectHtml(`sched_target_${idx}`, targetOptions, currentTargetKey, (val) => {
            updateScheduleTarget(idx, val);
            renderSchedules();
        }, "width:100%;", "compact");

        const modeSelHtml = renderGabSelectHtml(`sched_mode_${idx}`, modeOptions, s.schedule_mode || "daily", (val) => {
            updateScheduleField(idx, "schedule_mode", val);
        }, "width:100%;", "compact");

        const postSelHtml = renderGabSelectHtml(`sched_post_${idx}`, POST_ACTION_OPTIONS, actVal, (val) => {
            updateScheduleField(idx, "post_action", val);
            renderSchedules();
        }, "width:100%;", "compact");

        const condSelHtml = renderGabSelectHtml(`sched_cond_${idx}`, ACTION_CONDITION_OPTIONS, condVal, (val) => {
            updateScheduleField(idx, "action_condition", val);
            renderSchedules();
        }, "width:100%;", "compact");

        return `
        <div id="sched_box_${escapeHtml(s.id)}" class="pipeline-step-box ${runState ? "running" : ""}" onclick="onCardDrawerClick(event, '${sDrawerKey}')">
            <div class="pipeline-step">
                <div class="sched-main-left">
                    <input type="checkbox" class="gab-switch" ${s.enabled ? "checked" : ""} onchange="updateScheduleField(${idx}, 'enabled', this.checked); saveScheduleIdx(${idx});" title="启用/停用">
                    <div class="sched-main-text">
                        <div class="sched-title">${escapeHtml(s.name)}</div>
                        <div class="sched-sub">${modeSummary} · ${escapeHtml(targetDisplayName)}${actionPill}</div>
                        <div id="sched_run_meta_${escapeHtml(s.id)}">${buildScheduleLiveMetaHtml(runState)}</div>
                    </div>
                </div>
                <div class="sched-actions">
                    <span id="sched_run_badge_${escapeHtml(s.id)}" class="sched-actions">${buildScheduleStatusTagsHtml(s, runState)}</span>
                    <span id="sched_run_action_${escapeHtml(s.id)}">${buildScheduleRunActionHtml(s.id, runState)}</span>
                    <button class="btn-icon primary" onclick="saveScheduleIdx(${idx})" title="保存">${ICONS.save}</button>
                    <button class="btn-icon danger" onclick="deleteSchedule('${escapeHtml(s.id)}')" title="删除">${ICONS.trash}</button>
                </div>
            </div>
            <div id="${sDrawerKey}" data-display="grid" class="pipeline-step-drawer sched-drawer-grid ${sDrawerCollapsed ? "u-hidden" : ""}">
                <div>
                    <div class="sched-field-label">计划名称</div>
                    <input class="input sched-field-input" value="${escapeHtml(s.name)}" onchange="updateScheduleField(${idx}, 'name', this.value)">
                </div>
                <div>
                    <div class="sched-field-label">执行目标</div>
                    ${targetSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">触发方式</div>
                    ${modeSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">${s.schedule_mode === "daily" ? "触发时间" : "间隔(分钟)"}</div>
                    ${s.schedule_mode === "daily" ? renderGabTimePickerHtml(
                        `sched_time_${s.id || idx}`,
                        s.daily_time,
                        (val) => updateScheduleField(idx, "daily_time", val)
                    ) : `
                        <input type="number" class="input input-sm" value="${s.interval_minutes}" onchange="updateScheduleField(${idx}, 'interval_minutes', parseInt(this.value||60))">
                    `}
                </div>
                <div>
                    <div class="sched-field-label">结束后动作</div>
                    ${postSelHtml}
                </div>
                <div>
                    <div class="sched-field-label">触发条件</div>
                    ${condSelHtml}
                </div>
                <div class="sched-win-box">
                    <div class="sched-win-top">
                        <label class="sched-win-check">
                            <input type="checkbox" ${s.sync_to_windows ? "checked" : ""} onchange="updateScheduleField(${idx}, 'sync_to_windows', this.checked); saveScheduleIdx(${idx});">
                            <span class="sched-win-label">同步 Windows 任务计划</span>
                        </label>
                        <span class="sched-win-status ${s.sync_to_windows ? "is-synced" : ""}">
                            ${s.sync_to_windows ? "● 系统底层已托管" : "○ 仅应用内定时"}
                        </span>
                    </div>
                    ${s.sync_to_windows ? `
                        <label class="sched-wake-check">
                            <input type="checkbox" ${s.wake_to_run !== false ? "checked" : ""} onchange="updateScheduleField(${idx}, 'wake_to_run', this.checked); saveScheduleIdx(${idx});">
                            <span>睡眠/待机时唤醒电脑 (WakeToRun)</span>
                        </label>
                    ` : ""}
                </div>
            </div>
        </div>`;
    }).join("");
}

export function updateScheduleField(idx, field, val) {
    appState.config.schedules[idx][field] = val;
    if (field === "schedule_mode") renderSchedules();
}

export function updateScheduleTarget(idx, combined) {
    const [ttype, tid] = combined.split(":");
    appState.config.schedules[idx].target_type = ttype;
    appState.config.schedules[idx].target_id = tid;
}

export async function saveScheduleIdx(idx) {
    try {
        const item = appState.config.schedules[idx];
        const res = await apiCall("/api/schedules", "POST", item);
        const winInfo = res?.windows_sync;
        if (item.sync_to_windows && item.enabled) {
            if (winInfo && winInfo.success) {
                showToast(`已保存计划并同步至 Windows 任务计划: ${item.name}`, "#10b981");
            } else if (winInfo && !winInfo.success) {
                showToast(`已保存计划，但系统任务同步提示: ${winInfo.error || "权限不足"}`, "#f59e0b");
            } else {
                showToast(`已保存计划并托管至系统底层: ${item.name}`, "#10b981");
            }
        } else {
            showToast(`已保存定时计划: ${item.name}`, "#10b981");
        }
        refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function manuallyTriggerSchedule(schedId) {
    try {
        showToast("正在触发定时计划...", "#3b82f6");
        await prepareBackgroundLaunchForTask(false);
        const res = await apiCall(`/api/schedules/${encodeURIComponent(schedId)}/trigger`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功触发计划", "#10b981");
            focusRightSection("terminal");
            refreshState();
            if (appState.config.settings?.auto_minimize_on_run ?? true) {
                await prepareBackgroundLaunchForTask(true);
            }
        } else {
            showToast(res?.error || "触发计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("触发计划失败: " + e.message, "#ef4444");
    }
}

export async function stopRunningSchedule(schedId) {
    try {
        showToast("正在中止定时计划...", "#f59e0b");
        const res = await apiCall(`/api/schedules/${encodeURIComponent(schedId)}/stop`, "POST");
        if (res && res.success) {
            showToast(res.message || "已发送中止指令", "#ef4444");
            refreshState();
        } else {
            showToast(res?.error || "中止计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("中止计划失败: " + e.message, "#ef4444");
    }
}

export async function syncScheduleToWindows(schedId) {
    try {
        showToast("正在同步注册至 Windows 任务计划程序...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/sync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功同步至 Windows 任务计划程序！", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "同步 Windows 任务计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("同步 Windows 任务计划失败: " + e.message, "#ef4444");
    }
}

export async function unsyncScheduleFromWindows(schedId) {
    try {
        showToast("正在从 Windows 任务计划程序移除...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/unsync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已从 Windows 任务计划注销", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "注销失败", "#ef4444");
        }
    } catch (e) {
        showToast("注销失败: " + e.message, "#ef4444");
    }
}

export async function addNewSchedule() {
    const q = getMainQueue();
    const newItem = {
        id: "sched_" + Math.random().toString(36).substring(2, 8),
        name: "每日定时清理",
        enabled: true,
        target_type: "queue",
        target_id: q.id,
        schedule_mode: "daily",
        daily_time: "20:00",
        interval_minutes: 240,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        post_action: "none",
        action_condition: "always",
        sync_to_windows: false,
        wake_to_run: true
    };
    await apiCall("/api/schedules", "POST", newItem);
    showToast("已新增定时规则", "#10b981");
    refreshState();
}

export async function deleteSchedule(id) {
    if (appState.config.settings?.confirm_before_delete !== false) {
        const ok = await showConfirmDialog({
            title: "删除定时计划",
            message: "确定要删除该定时触发规则吗？删除后该计划将停止自动执行。",
            confirmText: "删除规则",
            isDanger: true
        });
        if (!ok) return;
    }
    await apiCall(`/api/schedules/${id}`, "DELETE");
    showToast("已删除定时规则", "#10b981");
    refreshState();
}

