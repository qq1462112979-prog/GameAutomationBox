// GameAutomationBox (GAB) - 全局 100% 统一上下文右键菜单分发器
import { appState, uiState } from "../core/state.js";
import { refreshState } from "../core/api.js";
import { showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { openGabContextMenu, isEditableContextTarget } from "../ui/context_menu.js";
import { switchView } from "./dashboard_cockpit.js";
import {
    getMainQueue,
    renderPipeline,
    saveQueueChanges,
    toggleStepEnabled,
    setStepParamMode,
    fillStepWithToolArgs,
    removeStep,
} from "./dashboard_pipeline.js";
import { launchGameClient, openEditGameModal, addToolToGame, deleteGame } from "./game_modals.js";
import { selectGameTab, toggleSidebarCollapse } from "./tools_cockpit.js";
import { openAdapterCenterModal } from "./adapter_center.js";
import { openRemotePortalModal } from "./remote_portal.js";
import { clearTerminalLogs } from "./diagnostics.js";

function _supportsTextSelection(el) {
    if (!el) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName !== "INPUT") return false;
    const type = String(el.getAttribute("type") || "text").toLowerCase();
    return !["number", "date", "time", "datetime-local", "month", "week"].includes(type);
}

function _captureSelectionSnapshot(el) {
    const val = String(el.value ?? "");
    if (_supportsTextSelection(el)) {
        try {
            const start = typeof el.selectionStart === "number" ? el.selectionStart : 0;
            const end = typeof el.selectionEnd === "number" ? el.selectionEnd : start;
            return {
                supportsRange: true,
                start,
                end,
                selectedText: val.slice(start, end),
            };
        } catch (_) {}
    }
    const winSel = window.getSelection()?.toString() || "";
    return {
        supportsRange: false,
        start: 0,
        end: val.length,
        selectedText: winSel || val,
    };
}

async function _writeClipboardText(text) {
    const content = String(text ?? "");
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
            await navigator.clipboard.writeText(content);
            return true;
        } catch (_) {}
    }
    try {
        const tmp = document.createElement("textarea");
        tmp.value = content;
        tmp.setAttribute("readonly", "");
        tmp.style.position = "fixed";
        tmp.style.opacity = "0";
        document.body.appendChild(tmp);
        tmp.select();
        const ok = document.execCommand("copy");
        tmp.remove();
        return ok;
    } catch (_) {
        return false;
    }
}

async function _readClipboardText() {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        try {
            return await navigator.clipboard.readText();
        } catch (_) {
            showToast("当前环境受浏览器权限限制，请使用 Ctrl+V 粘贴", "#f59e0b");
            return null;
        }
    }
    showToast("当前浏览器不支持菜单读取剪贴板，请使用 Ctrl+V", "#f59e0b");
    return null;
}

function _applyValueEdit(el, replacement, snap, dispatchChange = false) {
    el.focus({ preventScroll: true });
    if (snap.supportsRange && typeof el.setRangeText === "function") {
        try {
            el.setRangeText(replacement, snap.start, snap.end, "end");
        } catch (_) {
            el.value = replacement;
        }
    } else {
        el.value = replacement;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (dispatchChange) {
        el.dispatchEvent(new Event("change", { bubbles: true }));
    }
}

function _openEditableMenu(event, el) {
    const isReadOnly = Boolean(el.readOnly || el.disabled || el.getAttribute("aria-readonly") === "true");
    const val = String(el.value ?? "");
    const snap = _captureSelectionSnapshot(el);
    const hasSelection = Boolean(snap.selectedText);
    const isYamlEditor = el.id === "adapterYamlTextarea";

    const editSection = [
        {
            label: "剪切",
            iconHtml: ICONS.copy,
            hint: "Ctrl+X",
            disabled: isReadOnly || !hasSelection,
            onClick: async () => {
                const ok = await _writeClipboardText(snap.selectedText);
                if (!ok) {
                    showToast("复制失败，请使用 Ctrl+X", "#f59e0b");
                    return;
                }
                const next = snap.supportsRange ? "" : "";
                _applyValueEdit(el, next, snap, true);
            },
        },
        {
            label: "复制",
            iconHtml: ICONS.copy,
            hint: "Ctrl+C",
            disabled: !hasSelection,
            onClick: async () => {
                const ok = await _writeClipboardText(snap.selectedText);
                if (ok) showToast("已复制到剪贴板", "#10b981");
            },
        },
        {
            label: "粘贴",
            iconHtml: ICONS.fileText,
            hint: "Ctrl+V",
            disabled: isReadOnly,
            onClick: async () => {
                const text = await _readClipboardText();
                if (text === null) return;
                _applyValueEdit(el, text, snap, true);
            },
        },
    ];

    const bulkSection = [
        {
            label: "全选",
            iconHtml: ICONS.listChecks,
            hint: "Ctrl+A",
            disabled: !val,
            onClick: () => {
                el.focus({ preventScroll: true });
                if (typeof el.select === "function") el.select();
            },
        },
        {
            label: "清空内容",
            iconHtml: ICONS.trash,
            variant: "danger",
            disabled: isReadOnly || !val,
            onClick: () => {
                _applyValueEdit(el, "", { supportsRange: true, start: 0, end: val.length }, true);
            },
        },
    ];

    openGabContextMenu({
        key: "editable",
        targetId: el.id || "",
        title: isYamlEditor ? "YAML 源码编辑器" : "文本输入操作",
        subtitle: isReadOnly ? "只读文本框" : "支持剪切 / 复制 / 粘贴与全选",
        iconHtml: ICONS.fileText,
        sections: [editSection, bulkSection],
        event,
    });
}

function _openGameContextMenu(event, gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return false;

    const toolCount = (appState.config.tools || []).filter(t => t.game_id === gameId).length;
    const isActive = uiState.currentActiveGameId === gameId;
    const platformLabel = game.platform === "pc" ? "PC 客户端" : "安卓模拟器";

    const primarySection = [];
    if (!isActive) {
        primarySection.push({
            label: "切换到该游戏",
            iconHtml: ICONS.chevron,
            variant: "highlight",
            onClick: () => selectGameTab(game.id),
        });
    }
    primarySection.push(
        {
            label: "启动游戏客户端",
            iconHtml: ICONS.play,
            onClick: () => launchGameClient(game.id),
        },
        {
            label: "编辑游戏设置",
            iconHtml: ICONS.settings,
            onClick: () => openEditGameModal(game.id),
        },
        {
            label: "为该游戏添加脚本",
            iconHtml: ICONS.plus,
            onClick: () => addToolToGame(game.id),
        }
    );

    const dangerSection = [
        {
            label: "删除游戏条目",
            iconHtml: ICONS.trash,
            variant: "danger",
            onClick: () => deleteGame(game.id),
        },
    ];

    openGabContextMenu({
        key: "game",
        targetId: game.id,
        title: game.name || "未命名游戏",
        subtitle: `${platformLabel} · ${toolCount} 个脚本`,
        iconHtml: ICONS.window,
        sections: [primarySection, dangerSection],
        event,
    });
    return true;
}

async function _movePipelineStep(idx, delta) {
    const steps = getMainQueue().steps || [];
    const targetIdx = idx + delta;
    if (idx < 0 || idx >= steps.length || targetIdx < 0 || targetIdx >= steps.length) return;
    const [moved] = steps.splice(idx, 1);
    steps.splice(targetIdx, 0, moved);
    renderPipeline(true);
    await saveQueueChanges();
    showToast("已更新步骤顺序", "#10b981");
}

function _openPipelineStepContextMenu(event, idx) {
    const steps = getMainQueue().steps || [];
    if (idx < 0 || idx >= steps.length) return false;
    const step = steps[idx];
    const tool = (appState.config.tools || []).find(t => t.id === step.tool_id);
    const toolName = tool ? tool.name : step.tool_id;
    const isPreset = (step.param_mode || "preset") !== "custom";

    const controlSection = [
        {
            label: step.enabled ? "跳过该步骤" : "启用该步骤",
            iconHtml: ICONS.zap,
            variant: step.enabled ? "" : "highlight",
            onClick: () => toggleStepEnabled(idx, !step.enabled),
        },
        {
            label: isPreset ? "切换为自定义覆盖参数" : "切换为库预设参数",
            iconHtml: ICONS.sliders,
            onClick: () => setStepParamMode(idx, isPreset ? "custom" : "preset"),
        },
    ];
    if (!isPreset) {
        controlSection.push({
            label: "填入当前脚本库参数",
            iconHtml: ICONS.copy,
            onClick: () => fillStepWithToolArgs(idx),
        });
    }

    const orderSection = [
        {
            label: "上移一位",
            iconHtml: ICONS.up,
            disabled: idx === 0,
            onClick: () => _movePipelineStep(idx, -1),
        },
        {
            label: "下移一位",
            iconHtml: ICONS.down,
            disabled: idx >= steps.length - 1,
            onClick: () => _movePipelineStep(idx, 1),
        },
    ];

    const dangerSection = [
        {
            label: "移除该步骤",
            iconHtml: ICONS.trash,
            variant: "danger",
            onClick: () => removeStep(idx),
        },
    ];

    openGabContextMenu({
        key: "pipeline_step",
        targetId: String(idx),
        title: `步骤 #${idx + 1} · ${toolName}`,
        subtitle: `${step.enabled ? "已启用" : "已跳过"} · ${isPreset ? "库预设参数" : "自定义覆盖参数"}`,
        iconHtml: ICONS.listChecks,
        sections: [controlSection, orderSection, dangerSection],
        event,
    });
    return true;
}

function _openTerminalContextMenu(event, selectedText) {
    const logs = appState.logs || [];
    const chk = document.getElementById("chkTerminalAutoScroll");
    const autoScroll = chk ? chk.checked : true;

    const copySection = [];
    if (selectedText) {
        copySection.push({
            label: "复制选中文本",
            iconHtml: ICONS.copy,
            variant: "highlight",
            hint: "Ctrl+C",
            onClick: async () => {
                const ok = await _writeClipboardText(selectedText);
                if (ok) showToast("已复制选中日志", "#10b981");
            },
        });
    }
    copySection.push({
        label: "复制全部日志",
        iconHtml: ICONS.fileText,
        disabled: logs.length === 0,
        onClick: async () => {
            const ok = await _writeClipboardText(logs.join("\n"));
            if (ok) showToast(`已复制 ${logs.length} 条日志`, "#10b981");
        },
    });

    const controlSection = [
        {
            label: autoScroll ? "关闭自动滚屏" : "开启自动滚屏",
            iconHtml: ICONS.pin,
            onClick: () => {
                if (chk) chk.checked = !autoScroll;
            },
        },
        {
            label: "清空终端日志",
            iconHtml: ICONS.trash,
            variant: "danger",
            disabled: logs.length === 0,
            onClick: () => clearTerminalLogs(),
        },
    ];

    openGabContextMenu({
        key: "terminal",
        targetId: "rcard_terminal",
        title: "终端实时日志",
        subtitle: `共 ${logs.length} 条记录`,
        iconHtml: ICONS.terminal,
        sections: [copySection, controlSection],
        event,
    });
}

function _openWorkspaceFallbackMenu(event, selectedText) {
    const sections = [];
    if (selectedText) {
        sections.push([
            {
                label: "复制选中文本",
                iconHtml: ICONS.copy,
                variant: "highlight",
                hint: "Ctrl+C",
                onClick: async () => {
                    const ok = await _writeClipboardText(selectedText);
                    if (ok) showToast("已复制到剪贴板", "#10b981");
                },
            },
        ]);
    }

    const navSection = [
        {
            label: "刷新全量状态",
            iconHtml: ICONS.refresh,
            hint: "同步",
            onClick: () => refreshState(),
        },
        {
            label: "前往控制台",
            iconHtml: ICONS.listChecks,
            onClick: () => switchView("dashboard"),
        },
        {
            label: "前往脚本库",
            iconHtml: ICONS.window,
            onClick: () => switchView("tools"),
        },
    ];

    const toolsSection = [
        {
            label: "打开脚本适配器中心",
            iconHtml: ICONS.sliders,
            onClick: () => openAdapterCenterModal(),
        },
        {
            label: "打开全局系统设置",
            iconHtml: ICONS.settings,
            onClick: () => switchView("settings"),
        },
        {
            label: "配置安卓远程入口",
            iconHtml: ICONS.phone,
            onClick: () => openRemotePortalModal(),
        },
        {
            label: document.getElementById("leftAppSidebar")?.classList.contains("is-collapsed")
                ? "展开左侧导航栏"
                : "收起左侧导航栏",
            iconHtml: ICONS.dock,
            onClick: () => toggleSidebarCollapse(),
        },
    ];

    sections.push(navSection, toolsSection);

    openGabContextMenu({
        key: "workspace",
        targetId: "global",
        title: "GameAutomationBox",
        subtitle: "工作台快捷菜单",
        iconHtml: ICONS.zap,
        sections,
        event,
    });
}

let _globalContextBound = false;

export function initGlobalContextMenu() {
    if (_globalContextBound) return;
    _globalContextBound = true;

    document.addEventListener("contextmenu", (event) => {
        if (event.defaultPrevented) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        // 避免在自定义菜单本身上再次触发
        if (target.closest("#gabContextMenu")) {
            event.preventDefault();
            return;
        }

        // 100% 接管所有右键事件，彻底屏蔽浏览器/WebView2 原生菜单
        event.preventDefault();

        // 1. 优先处理可编辑输入框 / 文本域 / YAML 源码编辑器
        if (isEditableContextTarget(target)) {
            _openEditableMenu(event, target);
            return;
        }

        // 2. 流水线步骤行
        const stepEl = target.closest(".pipeline-step-box[data-step-idx]");
        if (stepEl) {
            const idx = Number(stepEl.getAttribute("data-step-idx"));
            if (!Number.isNaN(idx) && _openPipelineStepContextMenu(event, idx)) {
                return;
            }
        }

        // 3. 游戏标签或当前游戏概览头
        const gameEl = target.closest(".game-tab-item[data-game-id], .game-env-header-row[data-game-id]");
        if (gameEl) {
            const gid = gameEl.getAttribute("data-game-id") || "";
            if (gid && _openGameContextMenu(event, gid)) {
                return;
            }
        }

        const selectedText = (window.getSelection()?.toString() || "").trim();

        // 4. 终端日志区域
        if (target.closest("#rcard_terminal")) {
            _openTerminalContextMenu(event, selectedText);
            return;
        }

        // 5. 全局工作台兜底菜单
        _openWorkspaceFallbackMenu(event, selectedText);
    });
}

