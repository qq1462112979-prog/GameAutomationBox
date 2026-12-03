// GameAutomationBox (GAB) - PC 与移动端共享格式化与 URL 构造函数

export const POST_ACTION_LABELS = {
    none: "无动作",
    close_games: "关游戏与模拟器",
    close_gab_window: "关 GAB 窗口",
    exit_gab: "退出 GAB 服务",
    system_sleep: "电脑休眠",
    system_shutdown: "电脑关机",
};

export function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function fmtSecClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function buildGameIconUrl(execPath, androidPkg = "", emuDir = "", size = 64, cacheKey = "") {
    const p = new URLSearchParams({ size: String(size || 64) });
    if (execPath) p.set("path", execPath);
    if (androidPkg) p.set("package", androidPkg);
    if (emuDir) p.set("emu_dir", emuDir);
    const cleanKey = String(cacheKey || "").trim();
    if (cleanKey) p.set("v", cleanKey);
    return `/api/games/icon?${p.toString()}`;
}

export function buildGameIconUrlFromGame(game, size = 64, cacheKey = "") {
    const execPath = (game?.game_exec_path || "").trim();
    const androidPkg = (game?.android_package || "").trim();
    const emuDir = (game?.emulator_dir || "").trim();
    if (!execPath && !androidPkg) return "";
    return buildGameIconUrl(execPath, androidPkg, emuDir, size, cacheKey);
}

export function classifyLogSeverity(line) {
    const text = String(line || "");
    const low = text.toLowerCase();
    if (
        low.includes("[error]") ||
        low.includes("error") ||
        text.includes("告警") ||
        text.includes("异常") ||
        text.includes("错误") ||
        text.includes("失败") ||
        low.includes("exception") ||
        low.includes("traceback") ||
        text.includes("闪退") ||
        text.includes("卡死")
    ) {
        return "err";
    }
    if (
        low.includes("[warn]") ||
        low.includes("watchdog") ||
        text.includes("警告") ||
        text.includes("重试") ||
        text.includes("等待")
    ) {
        return "warn";
    }
    if (
        text.includes("顺利完成") ||
        text.includes("执行完毕") ||
        text.includes("完成") ||
        text.includes("成功") ||
        text.includes("已就绪")
    ) {
        return "ok";
    }
    if (
        text.includes("[GAB系统]") ||
        text.includes("[模拟器控制]") ||
        low.includes("[gab") ||
        text.includes("[系统")
    ) {
        return "sys";
    }
    return "";
}

export function matchesTerminalFilter(line, filterVal) {
    if (!filterVal || filterVal === "all") return true;
    const text = String(line || "");
    if (filterVal === "__gab__") {
        return text.includes("[GAB系统]") || text.includes("[模拟器控制]") || text.includes("[GAB]");
    }
    return text.includes(`[${filterVal}]`);
}

function hashStringFnv1a(str) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

export function buildToolIconVersion(tool, games = [], revision = 0) {
    if (!tool) return "";
    const gameList = Array.isArray(games) ? games : [];
    const parentGame = tool.game_id ? gameList.find(g => g && g.id === tool.game_id) : null;
    const sigSource = [
        tool.root_dir || "",
        tool.cli_exec_path || "",
        tool.gui_exec_path || "",
        tool.name || "",
        tool.game_id || "",
        parentGame?.game_exec_path || "",
        parentGame?.android_package || "",
        parentGame?.emulator_dir || "",
    ].join("|");
    return `${hashStringFnv1a(sigSource)}_${Number(revision || 0)}`;
}

export function buildToolIconUrl(toolId, size = 48, cacheKey = "") {
    const base = `/api/tools/${encodeURIComponent(toolId)}/icon?size=${Number(size || 48)}`;
    const cleanKey = String(cacheKey || "").trim();
    return cleanKey ? `${base}&v=${encodeURIComponent(cleanKey)}` : base;
}

const WEEKDAY_SHORT_NAMES = ["一", "二", "三", "四", "五", "六", "日"];

export function formatScheduleCycleSummary(s) {
    if (!s) return "";
    const mode = s.schedule_mode || "daily";
    const timeStr = s.daily_time || "04:30";

    if (mode === "daily") {
        const wds = Array.isArray(s.weekdays) ? [...new Set(s.weekdays)].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
        if (wds.length > 0 && wds.length < 7) {
            return `每周${wds.map(d => WEEKDAY_SHORT_NAMES[d] || "").filter(Boolean).join("/")} ${timeStr}`;
        }
        return `每天 ${timeStr}`;
    }

    if (mode === "weekly") {
        const wds = Array.isArray(s.weekdays) ? [...new Set(s.weekdays)].filter(d => d >= 0 && d <= 6).sort((a, b) => a - b) : [];
        if (wds.length === 7) return `每天 ${timeStr}`;
        if (wds.join(",") === "0,1,2,3,4") return `工作日 ${timeStr}`;
        if (wds.join(",") === "5,6") return `周末 ${timeStr}`;
        if (wds.length === 0) return `每周 (未选日期) ${timeStr}`;
        return `每周${wds.map(d => WEEKDAY_SHORT_NAMES[d] || "").join("/")} ${timeStr}`;
    }

    if (mode === "interval") {
        const mins = Math.max(1, Number(s.interval_minutes || 240));
        const durTxt = (mins >= 60 && mins % 60 === 0) ? `${mins / 60} 小时` : `${mins} 分钟`;
        if (s.interval_window_enabled) {
            const st = s.interval_window_start || "08:00";
            const ed = s.interval_window_end || "23:00";
            return `每 ${durTxt} (${st}–${ed})`;
        }
        return `每 ${durTxt}`;
    }

    if (mode === "monthly") {
        const days = Array.isArray(s.month_days)
            ? [...new Set(s.month_days)].filter(d => d >= 1 && d <= 31).sort((a, b) => a - b)
            : [1];
        const parts = days.map(d => `${d}日`);
        if (s.monthly_last_day) parts.push("月末");
        if (parts.length === 0) parts.push("1日");
        const daySummary = parts.length > 3 ? `${parts.slice(0, 3).join("/")}等${parts.length}天` : parts.join("/");
        return `每月 ${daySummary} ${timeStr}`;
    }

    if (mode === "once") {
        const raw = String(s.once_datetime || "").trim().replace("T", " ");
        if (!raw) return "单次待设时间";
        const nowYear = String(new Date().getFullYear());
        const disp = raw.startsWith(`${nowYear}-`) ? raw.slice(5, 16) : raw.slice(0, 16);
        return `单次 ${disp}`;
    }

    return `每天 ${timeStr}`;
}
