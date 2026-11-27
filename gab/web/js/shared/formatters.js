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

export function buildGameIconUrl(execPath, androidPkg = "", emuDir = "", size = 64) {
    const p = new URLSearchParams({ size: String(size || 64) });
    if (execPath) p.set("path", execPath);
    if (androidPkg) p.set("package", androidPkg);
    if (emuDir) p.set("emu_dir", emuDir);
    return `/api/games/icon?${p.toString()}`;
}

export function buildToolIconUrl(toolId, size = 48) {
    return `/api/tools/${encodeURIComponent(toolId)}/icon?size=${Number(size || 48)}`;
}
