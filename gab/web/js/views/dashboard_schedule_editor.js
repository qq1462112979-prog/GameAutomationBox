// 定时计划周期规则子表单构建与 inline 编辑状态变更模块
import { appState } from "../core/state.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { renderGabSelectHtml } from "../ui/select.js";
import { renderGabTimePickerHtml } from "../ui/timepicker.js";

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const intervalUnitMemory = {};
let _renderSchedulesFn = null;

export function registerScheduleEditorRenderer(fn) {
    _renderSchedulesFn = fn;
}

function triggerScheduleRerender() {
    if (typeof _renderSchedulesFn === "function") {
        _renderSchedulesFn();
    }
}

export function getDefaultOnceDatetime(dailyTime = "04:30") {
    const now = new Date();
    const [hh, mm] = (dailyTime || "04:30").split(":").map(n => parseInt(n, 10) || 0);
    const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    if (candidate.getTime() <= now.getTime() + 60_000) {
        candidate.setDate(candidate.getDate() + 1);
    }
    const y = candidate.getFullYear();
    const m = String(candidate.getMonth() + 1).padStart(2, "0");
    const d = String(candidate.getDate()).padStart(2, "0");
    return `${y}-${m}-${d} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function splitOnceDatetime(raw, fallbackTime = "04:30") {
    const cleaned = String(raw || "").trim().replace("T", " ");
    const m = cleaned.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/);
    if (m) return { date: m[1], time: m[2] };
    const def = getDefaultOnceDatetime(fallbackTime).split(" ");
    return { date: def[0], time: def[1] };
}

export function getIntervalUnitForSchedule(s) {
    const key = s.id || "__tmp__";
    if (intervalUnitMemory[key]) return intervalUnitMemory[key];
    const mins = Math.max(1, Number(s.interval_minutes || 240));
    const unit = (mins >= 60 && mins % 60 === 0) ? "hours" : "minutes";
    intervalUnitMemory[key] = unit;
    return unit;
}

export function buildCyclePrimaryFieldHtml(s, idx) {
    const mode = s.schedule_mode || "daily";
    const safeKey = s.id || idx;

    if (mode === "interval") {
        const unit = getIntervalUnitForSchedule(s);
        const mins = Math.max(1, Number(s.interval_minutes || 240));
        const displayVal = unit === "hours" ? Math.max(1, Math.round(mins / 60)) : mins;
        const unitOptions = [
            { value: "minutes", label: "分钟" },
            { value: "hours", label: "小时" },
        ];
        const unitSel = renderGabSelectHtml(`sched_int_unit_${idx}`, unitOptions, unit, (val) => {
            setScheduleIntervalUnit(idx, val);
        }, "width:80px;", "compact");
        return {
            label: "间隔时长",
            html: `
                <div class="input-addon is-sm">
                    <input type="number" class="input input-sm sched-interval-input" min="1" value="${displayVal}"
                        onchange="updateScheduleIntervalValue(${idx}, this.value)">
                    ${unitSel}
                </div>`,
        };
    }

    if (mode === "once") {
        const parts = splitOnceDatetime(s.once_datetime, s.daily_time || "04:30");
        return {
            label: "执行日期与时间",
            html: `
                <div class="sched-once-row">
                    <input type="date" class="input input-sm sched-date-input" value="${escapeHtml(parts.date)}"
                        onchange="updateScheduleOnceDate(${idx}, this.value)">
                    ${renderGabTimePickerHtml(
                        `sched_once_time_${safeKey}`,
                        parts.time,
                        (val) => updateScheduleOnceTime(idx, val)
                    )}
                </div>`,
        };
    }

    return {
        label: "执行时间",
        html: renderGabTimePickerHtml(
            `sched_time_${safeKey}`,
            s.daily_time || "04:30",
            (val) => updateScheduleField(idx, "daily_time", val)
        ),
    };
}

export function buildCycleExtraHtml(s, idx) {
    const mode = s.schedule_mode || "daily";
    const safeKey = s.id || idx;

    if (mode === "weekly") {
        const selected = new Set(Array.isArray(s.weekdays) ? s.weekdays : [0, 1, 2, 3, 4, 5, 6]);
        const arr = [...selected].sort((a, b) => a - b);
        const keyStr = arr.join(",");
        const pills = WEEKDAY_LABELS.map((lbl, dayNum) => `
            <button type="button" class="sched-day-pill ${selected.has(dayNum) ? "active" : ""}"
                onclick="toggleScheduleWeekday(${idx}, ${dayNum})">${lbl}</button>
        `).join("");
        return `
            <div class="sched-group-sub">
                <div class="sched-sub-head">
                    <span class="sched-field-label">执行星期</span>
                    <div class="sched-preset-btns">
                        <button type="button" class="sched-preset-btn ${keyStr === "0,1,2,3,4,5,6" ? "is-active" : ""}" onclick="setScheduleWeekdaysPreset(${idx}, 'everyday')">每天</button>
                        <button type="button" class="sched-preset-btn ${keyStr === "0,1,2,3,4" ? "is-active" : ""}" onclick="setScheduleWeekdaysPreset(${idx}, 'workdays')">工作日</button>
                        <button type="button" class="sched-preset-btn ${keyStr === "5,6" ? "is-active" : ""}" onclick="setScheduleWeekdaysPreset(${idx}, 'weekend')">周末</button>
                        <button type="button" class="sched-preset-btn ${keyStr === "0" ? "is-active" : ""}" onclick="setScheduleWeekdaysPreset(${idx}, 'monday')">每周一</button>
                    </div>
                </div>
                <div class="sched-weekday-strip">${pills}</div>
            </div>`;
    }

    if (mode === "interval") {
        const winEnabled = Boolean(s.interval_window_enabled);
        const startVal = s.interval_window_start || "08:00";
        const endVal = s.interval_window_end || "23:00";
        const overnightHint = endVal < startVal ? `<span class="sched-win-overnight">次日</span>` : "";
        return `
            <div class="sched-group-sub">
                <div class="sched-sub-head">
                    <label class="sched-inline-check">
                        <input type="checkbox" ${winEnabled ? "checked" : ""}
                            onchange="updateScheduleField(${idx}, 'interval_window_enabled', this.checked); renderSchedules();">
                        <span>限定每日生效时段</span>
                    </label>
                    <span class="sched-cycle-hint">${winEnabled ? "仅在时段内按间隔循环" : "全天 24 小时按间隔循环"}</span>
                </div>
                ${winEnabled ? `
                    <div class="sched-win-range-row">
                        ${renderGabTimePickerHtml(
                            `sched_win_start_${safeKey}`,
                            startVal,
                            (val) => { updateScheduleField(idx, "interval_window_start", val); triggerScheduleRerender(); }
                        )}
                        <span class="sched-range-sep">至</span>
                        ${renderGabTimePickerHtml(
                            `sched_win_end_${safeKey}`,
                            endVal,
                            (val) => { updateScheduleField(idx, "interval_window_end", val); triggerScheduleRerender(); }
                        )}
                        ${overnightHint}
                    </div>
                ` : ""}
            </div>`;
    }

    if (mode === "monthly") {
        const selectedDays = new Set(Array.isArray(s.month_days) ? s.month_days : [1]);
        const dayKey = [...selectedDays].sort((a, b) => a - b).join(",");
        const lastDay = Boolean(s.monthly_last_day);
        const dayButtons = Array.from({ length: 31 }, (_, i) => i + 1).map(day => `
            <button type="button" class="sched-month-pill ${selectedDays.has(day) ? "active" : ""}"
                onclick="toggleScheduleMonthDay(${idx}, ${day})">${day}</button>
        `).join("");
        return `
            <div class="sched-group-sub">
                <div class="sched-sub-head">
                    <span class="sched-field-label">每月执行日</span>
                    <div class="sched-preset-btns">
                        <button type="button" class="sched-preset-btn ${dayKey === "1" && !lastDay ? "is-active" : ""}" onclick="setScheduleMonthPreset(${idx}, 'first')">每月 1 日</button>
                        <button type="button" class="sched-preset-btn ${dayKey === "1,16" && !lastDay ? "is-active" : ""}" onclick="setScheduleMonthPreset(${idx}, 'biweekly')">1 日 / 16 日</button>
                    </div>
                </div>
                <div class="sched-month-calendar">
                    ${dayButtons}
                    <button type="button" class="sched-month-pill sched-month-last-btn ${lastDay ? "active" : ""}"
                        onclick="toggleScheduleMonthLastDay(${idx})">月末最后一天</button>
                </div>
            </div>`;
    }

    return "";
}

export function updateScheduleField(idx, field, val) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    item[field] = val;
    if (field === "schedule_mode") {
        if (val === "weekly" && (!Array.isArray(item.weekdays) || item.weekdays.length === 0)) {
            item.weekdays = [0, 1, 2, 3, 4];
        } else if (val === "daily") {
            item.weekdays = [0, 1, 2, 3, 4, 5, 6];
        } else if (val === "monthly" && (!Array.isArray(item.month_days) || item.month_days.length === 0) && !item.monthly_last_day) {
            item.month_days = [1];
        } else if (val === "once" && !item.once_datetime) {
            item.once_datetime = getDefaultOnceDatetime(item.daily_time || "04:30");
        }
        triggerScheduleRerender();
    }
}

export function setScheduleIntervalUnit(idx, unit) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    const key = item.id || "__tmp__";
    const prevUnit = intervalUnitMemory[key] || ((item.interval_minutes >= 60 && item.interval_minutes % 60 === 0) ? "hours" : "minutes");
    intervalUnitMemory[key] = unit;
    if (prevUnit !== unit && unit === "hours") {
        const hrs = Math.max(1, Math.round(Number(item.interval_minutes || 60) / 60));
        item.interval_minutes = hrs * 60;
    }
    triggerScheduleRerender();
}

export function updateScheduleIntervalValue(idx, rawVal) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    const unit = getIntervalUnitForSchedule(item);
    const num = Math.max(1, parseInt(rawVal || "1", 10) || 1);
    item.interval_minutes = unit === "hours" ? num * 60 : num;
}

export function updateScheduleOnceDate(idx, dateStr) {
    const item = appState.config.schedules[idx];
    if (!item || !dateStr) return;
    const parts = splitOnceDatetime(item.once_datetime, item.daily_time || "04:30");
    item.once_datetime = `${dateStr} ${parts.time}`;
    triggerScheduleRerender();
}

export function updateScheduleOnceTime(idx, timeStr) {
    const item = appState.config.schedules[idx];
    if (!item || !timeStr) return;
    const parts = splitOnceDatetime(item.once_datetime, item.daily_time || "04:30");
    item.once_datetime = `${parts.date} ${timeStr}`;
    triggerScheduleRerender();
}

export function toggleScheduleWeekday(idx, dayNum) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    const cur = new Set(Array.isArray(item.weekdays) ? item.weekdays : []);
    if (cur.has(dayNum)) {
        if (cur.size <= 1) {
            showToast("每周计划至少需保留 1 个执行日", "#f59e0b");
            return;
        }
        cur.delete(dayNum);
    } else {
        cur.add(dayNum);
    }
    item.weekdays = [...cur].sort((a, b) => a - b);
    triggerScheduleRerender();
}

export function setScheduleWeekdaysPreset(idx, preset) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    if (preset === "everyday") item.weekdays = [0, 1, 2, 3, 4, 5, 6];
    else if (preset === "workdays") item.weekdays = [0, 1, 2, 3, 4];
    else if (preset === "weekend") item.weekdays = [5, 6];
    else if (preset === "monday") item.weekdays = [0];
    triggerScheduleRerender();
}

export function toggleScheduleMonthDay(idx, dayNum) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    const cur = new Set(Array.isArray(item.month_days) ? item.month_days : []);
    if (cur.has(dayNum)) {
        if (cur.size <= 1 && !item.monthly_last_day) {
            showToast("每月计划至少需保留 1 个日期或启用月末", "#f59e0b");
            return;
        }
        cur.delete(dayNum);
    } else {
        cur.add(dayNum);
    }
    item.month_days = [...cur].sort((a, b) => a - b);
    triggerScheduleRerender();
}

export function toggleScheduleMonthLastDay(idx) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    if (item.monthly_last_day && (!Array.isArray(item.month_days) || item.month_days.length === 0)) {
        showToast("每月计划至少需保留 1 个日期或启用月末", "#f59e0b");
        return;
    }
    item.monthly_last_day = !item.monthly_last_day;
    triggerScheduleRerender();
}

export function setScheduleMonthPreset(idx, preset) {
    const item = appState.config.schedules[idx];
    if (!item) return;
    if (preset === "first") {
        item.month_days = [1];
        item.monthly_last_day = false;
    } else if (preset === "biweekly") {
        item.month_days = [1, 16];
        item.monthly_last_day = false;
    }
    triggerScheduleRerender();
}

export function updateScheduleTarget(idx, combined) {
    const [ttype, tid] = combined.split(":");
    appState.config.schedules[idx].target_type = ttype;
    appState.config.schedules[idx].target_id = tid;
}
