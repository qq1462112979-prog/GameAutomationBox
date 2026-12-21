// 游戏与自动化进程监控面板：自动轮询、分组渲染、接管与强杀弹窗
import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, resolveToolTakeoverMode } from "../core/utils.js";
import { buildKillProcessPayload } from "../shared/api_client.js";
import { syncToolCardsRunningState } from "./tool_cards.js";
import { openToolWebUiInGab } from "./webui.js";
import { takeoverToolNativeWindow } from "./tool_actions.js";

export let processPollingTimer = null;
export let isProcessPollingBusy = false;

const processListBoundContainers = new WeakSet();

function bindProcessListDelegation(container) {
    if (!container || processListBoundContainers.has(container)) return;
    processListBoundContainers.add(container);
    container.addEventListener("click", (e) => {
        const btn = e.target && typeof e.target.closest === "function"
            ? e.target.closest("button[data-proc-action]")
            : null;
        if (!btn || !container.contains(btn)) return;
        const action = btn.dataset.procAction;
        if (action === "kill") {
            const pid = Number(btn.dataset.pid);
            killProcess(
                pid,
                btn.dataset.name || "",
                btn.dataset.adbAddr || "",
                btn.dataset.androidPkg || "",
                btn.dataset.emuDir || ""
            );
        } else if (action === "webui") {
            openToolWebUiInGab(btn.dataset.toolId || "", false);
        } else if (action === "focus") {
            takeoverToolNativeWindow(btn.dataset.toolId || "", "focus", false);
        } else if (action === "minimize") {
            takeoverToolNativeWindow(btn.dataset.toolId || "", "minimize", false);
        }
    });
}

export function startProcessMonitorAutoPolling() {
    if (processPollingTimer) clearInterval(processPollingTimer);
    refreshProcessStatus();
    processPollingTimer = setInterval(async () => {
        if (document.hidden || isProcessPollingBusy) return;
        isProcessPollingBusy = true;
        try {
            await refreshProcessStatus();
        } finally {
            isProcessPollingBusy = false;
        }
    }, 2000);
}

export async function refreshProcessStatus() {
    const container = document.getElementById("processListContainer");
    const summaryTag = document.getElementById("procSummaryTag");
    const badgeProcCount = document.getElementById("badgeProcCount");
    bindProcessListDelegation(container);

    try {
        const res = await apiCall("/api/system/game-processes");
        uiState.lastProcessList = res;

        const data = res.data || res;
        uiState.toolPresence = data.tool_presence || {};
        syncToolCardsRunningState();

        const summary = data.summary || {};
        const activeCount = summary.total_running !== undefined ? summary.total_running : (res.active_count || 0);
        const totalMem = summary.total_memory_mb !== undefined ? summary.total_memory_mb : (res.total_memory_mb || 0);

        if (summaryTag) {
            summaryTag.textContent = `${activeCount} 运行 · ${totalMem} MB`;
            summaryTag.className = activeCount > 0 ? "tag tag-active" : "tag";
        }
        if (badgeProcCount) {
            badgeProcCount.textContent = activeCount;
            badgeProcCount.className = activeCount > 0 ? "nav-badge active-state" : "nav-badge";
        }

        if (!container) return;

        if (activeCount === 0) {
            container.innerHTML = `
            <div class="proc-empty-box">
                <div class="proc-section-heading">未检测到活跃的游戏或模拟器进程</div>
                <div class="text-sub-xs">当模拟器（雷电/MuMu）、游戏客户端或脚本启动时，此处将实时展示 PID、内存及状态。</div>
            </div>`;
            return;
        }

        let html = "";

        const renderGroup = (title, list, typeClass) => {
            if (!list || list.length === 0) return "";
            return `
            <div class="u-mb-3">
                <div class="proc-group-title">
                    ${title} (${list.length})
                </div>
                <div class="flex-col gap-5px">
                    ${list.map(p => {
                let subText = "";
                if (p.is_adb) {
                    subText = `${p.name ? `<code>${escapeHtml(p.name)}</code> · ` : ""}Android PID: ${p.pid} · ADB ${escapeHtml(p.adb_address || '')}`;
                } else {
                    const metaParts = [];
                    if (p.name) metaParts.push(`<code>${escapeHtml(p.name)}</code>`);
                    if (p.entry_label && p.entry_label.toLowerCase() !== (p.name || "").toLowerCase()) {
                        metaParts.push(`<code>${escapeHtml(p.entry_label)}</code>`);
                    }
                    if (Array.isArray(p.ports) && p.ports.length > 0) {
                        metaParts.push(p.ports.map(pt => `<code>:${escapeHtml(String(pt))}</code>`).join(" "));
                    }
                    metaParts.push(`PID: ${p.pid}`);
                    metaParts.push(`运行时长 ${escapeHtml(p.uptime_str || p.running_duration || '0m')}`);
                    subText = metaParts.join(" · ");
                }
                const dotCls = p.role === "web_service"
                    ? "is-service"
                    : (p.role === "task"
                        ? "is-task"
                        : (p.role === "gui"
                            ? "is-gui"
                            : (typeClass === "emu"
                                ? "is-emu"
                                : (typeClass === "game"
                                    ? "is-game"
                                    : (typeClass === "script" ? "is-script" : "is-other")))));
                const memLabel = p.is_adb ? "ADB" : `${p.memory_mb || 0} MB`;
                let takeoverBtnsHtml = "";
                if (!p.is_adb && p.tool_id && typeClass === "script") {
                    const matchedTool = (appState.config?.tools || []).find(t => t.id === p.tool_id) || null;
                    const mode = matchedTool
                        ? resolveToolTakeoverMode(matchedTool)
                        : (p.role === "web_service" ? "webui" : (p.role === "gui" ? "native_window" : "none"));
                    const safeTid = escapeHtml(p.tool_id);
                    if (mode === "webui" && (p.role === "web_service" || (Array.isArray(p.ports) && p.ports.length > 0))) {
                        takeoverBtnsHtml = `<button class="btn btn-sm proc-takeover-btn" data-proc-action="webui" data-tool-id="${safeTid}" title="在 GAB WebUI 面板中接管该服务">接管</button>`;
                    } else if (mode === "native_window" || (mode !== "none" && p.role === "gui")) {
                        takeoverBtnsHtml = `
                                    <button class="btn btn-sm proc-takeover-btn" data-proc-action="focus" data-tool-id="${safeTid}" title="恢复并前置唤起该客户端窗口">唤起</button>
                                    <button class="btn btn-sm proc-takeover-btn" data-proc-action="minimize" data-tool-id="${safeTid}" title="最小化该客户端窗口">最小化</button>
                                `;
                    }
                }
                const safePid = escapeHtml(String(p.pid));
                const safeName = escapeHtml(encodeURIComponent(p.name || ''));
                const killDataAttrs = p.is_adb
                    ? `data-proc-action="kill" data-pid="${safePid}" data-name="${safeName}" data-adb-addr="${escapeHtml(encodeURIComponent(p.adb_address || ''))}" data-android-pkg="${escapeHtml(encodeURIComponent(p.android_package || ''))}" data-emu-dir="${escapeHtml(encodeURIComponent(p.emu_dir || ''))}"`
                    : `data-proc-action="kill" data-pid="${safePid}" data-name="${safeName}"`;
                return `
                    <div class="proc-row">
                        <div class="proc-left">
                            <span class="proc-dot ${dotCls}"></span>
                            <div>
                                <div class="proc-name" title="${escapeHtml(p.name || p.display_name || '')}">${escapeHtml(p.display_name || p.name)}</div>
                                <div class="proc-sub">${subText}</div>
                            </div>
                        </div>
                        <div class="proc-right">
                            <span class="proc-mem-badge">${memLabel}</span>
                            ${takeoverBtnsHtml}
                            <button class="btn btn-sm btn-danger proc-kill-btn" ${killDataAttrs} title="${p.is_adb ? '通过 ADB 仅关闭模拟器内游戏' : '强制终止此进程'}">终止</button>
                        </div>
                    </div>`;
            }).join("")}
                </div>
            </div>`;
        };

        html += renderGroup("模拟器核心进程", data.emulators, "emu");
        html += renderGroup("游戏客户端进程", data.games, "game");
        html += renderGroup("自动化脚本与引擎", data.tools || data.scripts, "script");
        if (data.others && data.others.length > 0) {
            html += renderGroup("相关联进程", data.others, "other");
        }

        container.innerHTML = html;
    } catch (e) {
        if (container) {
            container.innerHTML = `<div class="proc-err-text">获取进程状态失败: ${escapeHtml(e.message)}</div>`;
        }
    }
}

export async function killProcess(pid, rawName, rawAdbAddr = "", rawAndroidPkg = "", rawEmuDir = "") {
    const safeDecode = (v) => {
        if (!v) return "";
        try { return decodeURIComponent(v); } catch { return v; }
    };
    const name = safeDecode(rawName);
    const adb_address = safeDecode(rawAdbAddr);
    const android_package = safeDecode(rawAndroidPkg);
    const emu_dir = safeDecode(rawEmuDir);
    const isAdb = Boolean(adb_address && android_package);

    const ok = await showConfirmDialog({
        title: isAdb ? "终止模拟器内游戏" : "强制终止进程",
        message: isAdb
            ? `确定要通过 ADB 结束模拟器内的游戏 [${android_package}] (${adb_address}) 吗？模拟器本身将继续保持运行。`
            : `确定要强制结束进程 [${name}] (PID: ${pid}) 吗？若为游戏或模拟器，可能会导致当前运行中的任务中断。`,
        confirmText: isAdb ? "关闭游戏" : "强制终止",
        isDanger: true
    });
    if (!ok) return;

    try {
        const payload = buildKillProcessPayload({
            pid,
            name,
            adbAddress: adb_address,
            androidPackage: android_package,
            emuDir: emu_dir,
        });
        const res = await apiCall("/api/system/kill-process", "POST", payload);
        if (res.success) {
            showToast(res.message || `已成功终止进程 [${name}]`, "#10b981");
            refreshProcessStatus();
        } else {
            showToast(res.error || "终止进程失败", "#ef4444");
        }
    } catch (e) {
        showToast("终止操作失败: " + e.message, "#ef4444");
    }
}

export async function killAllGamesDialog() {
    const ok = await showConfirmDialog({
        title: "清理全部游戏与模拟器进程",
        message: "确定要强制终止所有检测到的模拟器（雷电/MuMu等）、游戏客户端及脚本残留进程吗？此操作将立即释放系统内存，通常用于紧急清理卡死残留。",
        confirmText: "一键清理",
        isDanger: true
    });
    if (!ok) return;

    try {
        const res = await apiCall("/api/system/kill-all-games", "POST", {});
        if (res.success) {
            showToast(res.message || "已清理残留进程", "#10b981");
            refreshProcessStatus();
            refreshState();
        } else {
            showToast(res.error || "清理失败", "#ef4444");
        }
    } catch (e) {
        showToast("清理操作失败: " + e.message, "#ef4444");
    }
}
