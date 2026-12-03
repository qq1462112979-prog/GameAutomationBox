// 定时触发计划与 Windows 任务计划同步视图（列表渲染、运行态联动、右键菜单与 API 动作）
import { appState, collapseMemory, isCollapsed } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog } from "../core/utils.js";
import { formatScheduleCycleSummary } from "../shared/formatters.js";
import { renderGabSelectHtml } from "../ui/select.js";
import { renderFlowPickerHtml } from "../ui/flow_picker.js";
import { openGabContextMenu, isEditableContextTarget } from "../ui/context_menu.js";
import { ICONS } from "../ui/icons.js";
import { focusRightSection } from "./diagnostics.js";
import { getMainQueue, POST_ACTION_OPTIONS, ACTION_CONDITION_OPTIONS } from "./dashboard_pipeline.js";
import {
    buildCycleExtraHtml,
    buildCyclePrimaryFieldHtml,
    registerScheduleEditorRenderer,
    updateScheduleField,
    updateScheduleTarget,
} from "./dashboard_schedule_editor.js";

export {
    updateScheduleField,
    setScheduleIntervalUnit,
    updateScheduleIntervalValue,
    updateScheduleOnceDate,
    updateScheduleOnceTime,
    toggleScheduleWeekday,
    setScheduleWeekdaysPreset,
    toggleScheduleMonthDay,
    toggleScheduleMonthLastDay,
    setScheduleMonthPreset,
    updateScheduleTarget,
} from "./dashboard_schedule_editor.js";

function resolveScheduleTargetDisplayName(s, gamesById, queues, tools) {
    if (s.target_type === "tool") {
        const matchedTool = tools.find(t => t.id === s.target_id);
        if (!matchedTool) return "单个脚本";
        const g = matchedTool.game_id ? gamesById[matchedTool.game_id] : null;
        const gName = g ? g.name : (matchedTool.game_name || "");
        return gName ? `[${gName}] ${matchedTool.name}` : matchedTool.name;
    }
    const matchedQueue = queues.find(q => q.id === s.target_id);
    return matchedQueue?.name || "任务序列";
}

function generateCloneScheduleName(baseName, existingNames) {
    const cleanBase = String(baseName || "定时计划").replace(/\s*\(副本(?:\s+\d+)?\)$/, "").trim() || "定时计划";
    let candidate = `${cleanBase} (副本)`;
    let idx = 2;
    while (existingNames.has(candidate)) {
        candidate = `${cleanBase} (副本 ${idx})`;
        idx += 1;
    }
    return candidate;
}

export function buildScheduleStatusTagsHtml(s, runState) {
    const winSyncTag = s.sync_to_windows
        ? `<span class="tag sched-win-tag" title="已托管至 Windows 任务计划">Win 托管</span>`
        : "";
    const runningTag = runState
        ? `<span class="tag tag-primary"><span class="live-dot-pulse"></span>${escapeHtml(runState.phase_label || "运行中")}</span>`
        : "";
    return `${winSyncTag}${runningTag}`;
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

    const games = appState.config.games || [];
    const gamesById = {};
    games.forEach(g => { gamesById[g.id] = g; });

    const modeOptions = [
        { value: "daily", label: "每天固定时间" },
        { value: "weekly", label: "每周指定星期" },
        { value: "interval", label: "按间隔循环" },
        { value: "monthly", label: "每月固定日期" },
        { value: "once", label: "指定日期单次" },
    ];

    schedContainer.innerHTML = schedules.map((s, idx) => {
        const sDrawerKey = `sched_drawer_${s.id || idx}`;
        const sDrawerCollapsed = isCollapsed(sDrawerKey, false);
        const runState = schedStates[s.id] || null;
        const modeSummary = escapeHtml(formatScheduleCycleSummary(s));

        const actVal = s.post_action || "none";
        const condVal = s.action_condition || "always";
        const actionText = actionLabels[actVal] || "无动作";
        const condText = condLabels[condVal] || "无论成败";
        const isDangerous = actVal === "system_shutdown" || actVal === "exit_gab";
        const actionPill = (actVal && actVal !== "none")
            ? ` · 结束后：<b class="sched-action-accent ${isDangerous ? "is-danger" : ""}">${actionText} [${condText}]</b>`
            : "";

        const currentTargetKey = `${s.target_type || "queue"}:${s.target_id || "queue_daily_main"}`;
        const targetDisplayName = resolveScheduleTargetDisplayName(s, gamesById, queues, tools);

        const targetSelHtml = renderFlowPickerHtml(`sched_target_${idx}`, {
            mode: "target",
            value: currentTargetKey,
            compact: true,
            fullWidth: true,
            onChange: (val) => {
                updateScheduleTarget(idx, val);
                renderSchedules();
            },
        });

        const modeSelHtml = renderGabSelectHtml(`sched_mode_${idx}`, modeOptions, s.schedule_mode || "daily", (val) => {
            updateScheduleField(idx, "schedule_mode", val);
        }, "width:100%;", "compact");

        const primaryField = buildCyclePrimaryFieldHtml(s, idx);
        const cycleExtraHtml = buildCycleExtraHtml(s, idx);

        const postSelHtml = renderGabSelectHtml(`sched_post_${idx}`, POST_ACTION_OPTIONS, actVal, (val) => {
            updateScheduleField(idx, "post_action", val);
            renderSchedules();
        }, "width:100%;", "compact");

        const condSelHtml = renderGabSelectHtml(`sched_cond_${idx}`, ACTION_CONDITION_OPTIONS, condVal, (val) => {
            updateScheduleField(idx, "action_condition", val);
            renderSchedules();
        }, "width:100%;", "compact");

        const safeId = escapeHtml(s.id);
        return `
        <div id="sched_box_${safeId}" class="pipeline-step-box ${runState ? "running" : ""}"
            onclick="onCardDrawerClick(event, '${sDrawerKey}')"
            oncontextmenu="showScheduleContextMenu(event, '${safeId}')">
            <div class="pipeline-step">
                <div class="sched-main-left">
                    <input type="checkbox" class="gab-switch" ${s.enabled ? "checked" : ""} onchange="updateScheduleField(${idx}, 'enabled', this.checked); saveScheduleIdx(${idx});" title="启用/停用">
                    <div class="sched-main-text">
                        <div class="sched-title">${escapeHtml(s.name)}</div>
                        <div class="sched-sub">${modeSummary} · ${escapeHtml(targetDisplayName)}${actionPill}</div>
                        <div id="sched_run_meta_${safeId}">${buildScheduleLiveMetaHtml(runState)}</div>
                    </div>
                </div>
                <div class="sched-actions">
                    <span id="sched_run_badge_${safeId}" class="sched-actions">${buildScheduleStatusTagsHtml(s, runState)}</span>
                    <span id="sched_run_action_${safeId}">${buildScheduleRunActionHtml(s.id, runState)}</span>
                    <button class="btn-icon primary" onclick="saveScheduleIdx(${idx})" title="保存">${ICONS.save}</button>
                    <button class="btn-icon danger" onclick="deleteSchedule('${safeId}')" title="删除">${ICONS.trash}</button>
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

                <div class="sched-group-card">
                    <div class="sched-group-grid">
                        <div>
                            <div class="sched-field-label">循环周期</div>
                            ${modeSelHtml}
                        </div>
                        <div>
                            <div class="sched-field-label">${primaryField.label}</div>
                            ${primaryField.html}
                        </div>
                    </div>
                    ${cycleExtraHtml}
                </div>

                <div class="sched-group-card">
                    <div class="sched-group-grid">
                        <div>
                            <div class="sched-field-label">执行动作</div>
                            ${postSelHtml}
                        </div>
                        <div class="${actVal === "none" ? "sched-field-dimmed" : ""}">
                            <div class="sched-field-label">触发条件</div>
                            ${condSelHtml}
                        </div>
                    </div>
                </div>

                <div class="sched-win-box">
                    <div class="sched-win-top">
                        <label class="sched-win-check">
                            <input type="checkbox" ${s.sync_to_windows ? "checked" : ""} onchange="updateScheduleField(${idx}, 'sync_to_windows', this.checked); saveScheduleIdx(${idx});">
                            <span class="sched-win-label">同步 Windows 任务计划</span>
                        </label>
                        <span class="sched-win-status ${s.sync_to_windows ? "is-synced" : ""}">
                            ${s.sync_to_windows ? "● Windows 任务计划已托管" : "○ 仅 GAB 运行时触发"}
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

registerScheduleEditorRenderer(renderSchedules);

export function showScheduleContextMenu(event, schedId) {
    if (isEditableContextTarget(event.target)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();

    const schedules = appState.config.schedules || [];
    const idx = schedules.findIndex(s => s.id === schedId);
    if (idx < 0) return;
    const s = schedules[idx];
    const runState = (appState.schedule_states || {})[s.id] || null;

    const gamesById = {};
    (appState.config.games || []).forEach(g => { gamesById[g.id] = g; });
    const targetName = resolveScheduleTargetDisplayName(
        s,
        gamesById,
        appState.config.queues || [],
        appState.config.tools || [],
    );

    const primarySection = [
        {
            label: "复制定时计划 (创建副本)",
            iconHtml: ICONS.copy,
            variant: "highlight",
            hint: "副本",
            onClick: () => cloneScheduleItem(s.id),
        },
    ];

    const controlSection = [
        runState
            ? {
                label: "中止当前执行",
                iconHtml: ICONS.stop,
                variant: "danger",
                onClick: () => stopRunningSchedule(s.id),
            }
            : {
                label: "立即执行计划",
                iconHtml: ICONS.play,
                onClick: () => manuallyTriggerSchedule(s.id),
            },
        {
            label: s.enabled ? "停用该计划" : "启用该计划",
            iconHtml: ICONS.zap,
            onClick: () => {
                updateScheduleField(idx, "enabled", !s.enabled);
                saveScheduleIdx(idx);
            },
        },
        {
            label: s.sync_to_windows ? "取消 Windows 任务托管" : "同步至 Windows 任务计划",
            iconHtml: ICONS.window,
            onClick: () => {
                updateScheduleField(idx, "sync_to_windows", !s.sync_to_windows);
                saveScheduleIdx(idx);
            },
        },
    ];

    const dangerSection = [
        {
            label: "删除计划",
            iconHtml: ICONS.trash,
            variant: "danger",
            onClick: () => deleteSchedule(s.id),
        },
    ];

    openGabContextMenu({
        key: "schedule",
        targetId: s.id,
        title: s.name || "未命名计划",
        subtitle: `${formatScheduleCycleSummary(s)} · ${targetName}`,
        iconHtml: ICONS.listChecks,
        sections: [primarySection, controlSection, dangerSection],
        event,
    });
}

export async function cloneScheduleItem(schedId) {
    const schedules = appState.config.schedules || [];
    const src = schedules.find(s => s.id === schedId);
    if (!src) return;

    const cloned = JSON.parse(JSON.stringify(src));
    const existingIds = new Set(schedules.map(s => s.id));
    let newId = "";
    do {
        newId = "sched_" + Math.random().toString(36).substring(2, 8);
    } while (existingIds.has(newId));

    const existingNames = new Set(schedules.map(s => s.name));
    cloned.id = newId;
    cloned.name = generateCloneScheduleName(src.name || "定时计划", existingNames);
    cloned.sync_to_windows = false;
    cloned.last_triggered_date = null;
    cloned.last_triggered_ts = 0.0;

    try {
        await apiCall("/api/schedules", "POST", cloned);
        collapseMemory[`sched_drawer_${newId}`] = false;
        showToast(`已复制定时计划 [${cloned.name}]`, "#10b981");
        await refreshState();

        setTimeout(() => {
            const boxEl = document.getElementById(`sched_box_${newId}`);
            if (boxEl) {
                boxEl.scrollIntoView({ behavior: "smooth", block: "center" });
                boxEl.classList.add("is-just-cloned");
                setTimeout(() => boxEl.classList.remove("is-just-cloned"), 1600);
            }
        }, 120);
    } catch (e) {
        showToast("复制计划失败: " + e.message, "#ef4444");
    }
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
        const res = await apiCall(`/api/schedules/${encodeURIComponent(schedId)}/trigger`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功触发计划", "#10b981");
            focusRightSection("terminal");
            refreshState();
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

export async function addNewSchedule() {
    const q = getMainQueue();
    const newItem = {
        id: "sched_" + Math.random().toString(36).substring(2, 8),
        name: "每日定时任务",
        enabled: true,
        target_type: "queue",
        target_id: q.id,
        schedule_mode: "daily",
        daily_time: "20:00",
        interval_minutes: 240,
        interval_window_enabled: false,
        interval_window_start: "08:00",
        interval_window_end: "23:00",
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        month_days: [1],
        monthly_last_day: false,
        once_datetime: "",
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
