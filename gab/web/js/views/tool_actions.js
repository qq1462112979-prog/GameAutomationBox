import { appState, uiState, saveCollapseMemory, collapseMemory } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, getAdapterSummary, resolveToolTakeoverMode } from "../core/utils.js";
import { getGabSelectVal } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderPipeline, renderSchedules, renderHeaderAndBadges, renderLiveCockpit } from "./dashboard.js";
import { clearTerminalLogs, focusRightSection, switchRightFilter, checkSingleToolUpdate } from "./diagnostics.js";
import { openToolWebUiInGab, stopToolWebServiceFromWebui } from "./webui.js";
import { refreshProcessStatus } from "./tools_cockpit.js";
import { resolveToolCardRuntimeState } from "./tool_cards.js";
import { prepareBackgroundLaunchForTask } from "./settings_modals.js";

export async function launchToolGuiOnly(toolId) {
    try {
        await prepareBackgroundLaunchForTask(false);
        const res = await apiCall(`/api/tools/${toolId}/launch-gui`, "POST");
        if (res.success) {
            showToast(res.message, "#10b981");
            setTimeout(() => refreshProcessStatus(), 600);
        } else {
            showToast(res.error || "启动客户端失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动客户端异常: " + e.message, "#ef4444");
    }
}

export async function takeoverToolNativeWindow(toolId, action = "focus", autoStart = true) {
    try {
        const res = await apiCall(
            `/api/tools/${encodeURIComponent(toolId)}/window-takeover?action=${encodeURIComponent(action)}&auto_start=${autoStart ? "true" : "false"}`,
            "POST"
        );
        if (res.success) {
            showToast(res.message || "窗口操作已执行", res.found ? "#10b981" : "#3b82f6");
            setTimeout(() => refreshProcessStatus(), 500);
        } else {
            showToast(res.error || "原生窗口接管失败", "#ef4444");
        }
    } catch (e) {
        showToast("原生窗口接管异常: " + e.message, "#ef4444");
    }
}

const pendingToolActions = new Set();

export async function runSingleTool(toolId, useGui = false, dryRun = false) {
    if (pendingToolActions.has(toolId)) return;
    pendingToolActions.add(toolId);
    try {
        if (appState.config.settings?.auto_clear_logs_on_run) {
            await clearTerminalLogs();
        }
        await prepareBackgroundLaunchForTask(false);
        const res = await apiCall(`/api/tools/${toolId}/run`, "POST", {
            override_args: "",
            use_gui: useGui,
            dry_run: dryRun
        });
        if (res.success) {
            showToast(res.message, "#10b981");
            focusRightSection("terminal");
            refreshState();
            if (!dryRun && (appState.config.settings?.auto_minimize_on_run ?? true)) {
                await prepareBackgroundLaunchForTask(true);
            }
        } else {
            showToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showToast(e.message, "#ef4444");
    } finally {
        pendingToolActions.delete(toolId);
    }
}

export async function stopSingleTool(toolId) {
    if (pendingToolActions.has(toolId)) return;
    pendingToolActions.add(toolId);
    try {
        showToast("正在强制终止脚本与关联游戏进程...", "#f59e0b");
        const res = await apiCall(`/api/tools/${toolId}/stop`, "POST");
        showToast(res.message || "已全面终止脚本与关联游戏进程", "#ef4444");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    } finally {
        pendingToolActions.delete(toolId);
    }
}

export async function deleteTool(toolId) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const toolName = tool ? tool.name : "该工具";
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "移除工具",
            message: `确定要从控制台移除 [${toolName}] 吗？(不影响硬盘文件)`,
            confirmText: "确认移除",
            isDanger: true
        });
        if (!ok) return;
    }
    try {
        await apiCall(`/api/tools/${toolId}`, "DELETE");
        showToast(`已移除 [${toolName}]`, "#10b981");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}


export function generateCloneToolName(rawName, existingNames) {
    const trimmed = (rawName || "新脚本").trim();
    // 智能识别并递增命名，如 脚本 -> 脚本 (流程 2)；脚本 (流程 2) -> 脚本 (流程 3)
    const match = trimmed.match(/^(.*?)(?:\s*\((流程|副本)(?:\s*(\d+))?\))?$/);
    const coreName = (match && match[1]) ? match[1].trim() : trimmed;
    const kind = (match && match[2]) ? match[2] : "流程";
    let startIdx = (match && match[3]) ? parseInt(match[3], 10) + 1 : 2;

    let candidate = `${coreName} (${kind} ${startIdx})`;
    while (existingNames.has(candidate)) {
        startIdx++;
        candidate = `${coreName} (${kind} ${startIdx})`;
    }
    return candidate;
}

export async function cloneToolConfig(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) {
        showToast("未找到原脚本配置", "#ef4444");
        return;
    }

    // 优先从卡片当前实际编辑的表单中提取最新参数配置，未保存修改也可直接带入副本
    const sourceData = (typeof buildToolPayloadFromCard === "function" ? buildToolPayloadFromCard(toolId) : null) || JSON.parse(JSON.stringify(existing));
    const newTool = JSON.parse(JSON.stringify(sourceData));

    // 生成唯一的新ID（保留原ID前缀，便于语义识别）
    const baseId = (sourceData.id || "tool").replace(/_copy(_\d+)?$/, "");
    const existingIds = new Set((appState.config.tools || []).map(t => t.id));
    let newId = `${baseId}_copy`;
    let idIdx = 2;
    while (existingIds.has(newId)) {
        newId = `${baseId}_copy_${idIdx}`;
        idIdx++;
    }
    newTool.id = newId;

    // 生成递增流程名称
    const existingNames = new Set((appState.config.tools || []).map(t => t.name));
    newTool.name = generateCloneToolName(sourceData.name || "未命名脚本", existingNames);

    // 重置运行时状态元数据
    newTool.last_status = "idle";
    newTool.last_run_time = null;

    try {
        await apiCall("/api/tools", "POST", newTool);
        showToast(`已成功复制脚本流程 [${newTool.name}]`, "#10b981");

        // 默认展开新卡片，方便立刻微调不同流程参数
        collapseMemory[`tool_card_${newTool.id}`] = false;

        // 若原脚本归属于某个游戏，确保当前激活该游戏标签页
        if (newTool.game_id) {
            uiState.currentActiveGameId = newTool.game_id;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }

        await refreshState();

        // 视图平滑滚动并高亮闪烁新卡片
        setTimeout(() => {
            const cardEl = document.getElementById(`tool_card_${newTool.id}`);
            if (cardEl) {
                cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
                cardEl.style.transition = "box-shadow 0.35s ease, border-color 0.35s ease";
                cardEl.style.borderColor = "#10b981";
                cardEl.style.boxShadow = "0 0 18px rgba(16, 185, 129, 0.45)";
                setTimeout(() => {
                    cardEl.style.borderColor = "";
                    cardEl.style.boxShadow = "";
                }, 1600);
            }
        }, 150);
    } catch (e) {
        showToast("复制脚本失败: " + e.message, "#ef4444");
    }
}

export function showToolContextMenu(event, toolId) {
    const target = event.target;
    // 允许在卡片内部的输入框、文本域内使用浏览器原生的剪贴板菜单
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();

    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    if (!tool) return;

    let menuEl = document.getElementById("gabContextMenu");
    if (!menuEl) {
        menuEl = document.createElement("div");
        menuEl.id = "gabContextMenu";
        menuEl.className = "gab-context-menu";
        document.body.appendChild(menuEl);

        document.addEventListener("pointerdown", (e) => {
            if (uiState.activeContextMenuToolId && menuEl && !menuEl.contains(e.target)) {
                closeContextMenu();
            }
        });
        window.addEventListener("scroll", () => closeContextMenu(), true);
        window.addEventListener("resize", () => closeContextMenu());
        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape") closeContextMenu();
        });
    }

    uiState.activeContextMenuToolId = toolId;
    const runningMap = appState.running_tools || {};
    const presence = (uiState.toolPresence || {})[tool.id] || null;
    const rt = resolveToolCardRuntimeState(runningMap[tool.id] || null, presence);
    const takeoverMode = resolveToolTakeoverMode(tool);
    const adapterSummary = getAdapterSummary(tool.adapter_id || "generic");
    const hasGuiPath = Boolean((tool.gui_exec_path || tool.cli_exec_path || "").trim());

    menuEl.innerHTML = `
        <div class="gab-context-menu-header">
            <div class="gab-context-menu-title">
                ${ICONS.window}
                <span>${escapeHtml(tool.name)}</span>
            </div>
            <div class="gab-context-menu-sub">快捷操作菜单</div>
        </div>
        <button type="button" class="gab-context-menu-item highlight" onclick="closeContextMenu(); cloneToolConfig('${tool.id}')">
            ${ICONS.copy}
            <span>复制脚本流程 (生成副本)</span>
        </button>
        <div class="gab-context-menu-divider"></div>
        ${!rt.isTaskRunning ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, false)">
                ${ICONS.play}
                <span>运行脚本</span>
            </button>
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, true)">
                ${ICONS.flask}
                <span>模拟演练</span>
            </button>
        ` : `
            <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); stopSingleTool('${tool.id}')">
                ${ICONS.stop}
                <span>终止运行</span>
            </button>
        `}
        ${takeoverMode === "native_window" ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); takeoverToolNativeWindow('${tool.id}', 'focus', true)">
                ${ICONS.window}
                <span>${rt.isGuiRunning ? '前置唤起客户端窗口' : '启动并接管窗口'}</span>
            </button>
            ${rt.isGuiRunning ? `
                <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); takeoverToolNativeWindow('${tool.id}', 'minimize', false)">
                    ${ICONS.window}
                    <span>最小化客户端窗口</span>
                </button>
            ` : ""}
        ` : ""}
        ${takeoverMode === "webui" ? `
            ${(hasGuiPath && adapterSummary?.web_launch_mode !== "cli") ? `
                <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); launchToolGuiOnly('${tool.id}')">
                    ${ICONS.window}
                    <span>${rt.isGuiRunning ? '前置唤起客户端 (GUI)' : '启动客户端 (GUI)'}</span>
                </button>
            ` : ""}
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openToolWebUiInGab('${tool.id}')">
                ${ICONS.externalLink}
                <span>${rt.isWebRunning ? '打开 WebUI 接管面板' : '拉起并接管 WebUI'}</span>
            </button>
            ${rt.isWebRunning ? `
                <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); stopToolWebServiceFromWebui('${tool.id}')">
                    ${ICONS.stop}
                    <span>停止 Web 服务</span>
                </button>
            ` : ""}
        ` : ""}
        <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openAdapterSettings('${tool.id}')">
            ${ICONS.sliders}
            <span>适配器设置</span>
        </button>
        <div class="gab-context-menu-divider"></div>
        <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); deleteTool('${tool.id}')">
            ${ICONS.trash}
            <span>移除脚本</span>
        </button>
    `;

    menuEl.classList.add("open");

    // 计算菜单位置，做全屏安全边界防溢出
    const menuWidth = 210;
    const menuHeight = menuEl.offsetHeight || 230;
    let posX = event.clientX;
    let posY = event.clientY;

    if (posX + menuWidth > window.innerWidth - 10) {
        posX = Math.max(10, window.innerWidth - menuWidth - 10);
    }
    if (posY + menuHeight > window.innerHeight - 10) {
        posY = Math.max(10, window.innerHeight - menuHeight - 10);
    }

    menuEl.style.left = `${posX}px`;
    menuEl.style.top = `${posY}px`;
}

export function closeContextMenu() {
    const menuEl = document.getElementById("gabContextMenu");
    if (menuEl) {
        menuEl.classList.remove("open");
    }
    uiState.activeContextMenuToolId = null;
}

// -------------------------------------------------------------------------
// 脚本库管理：导入、就地新建、整卡配置保存与路径探测
// -------------------------------------------------------------------------
export async function quickImportByDialog() {
    try {
        showToast("请在弹出的窗口中选择工具根目录...", "#3b82f6");
        const pick = await apiCall("/api/dialog/pick", "POST", { mode: "folder", initial_dir: "" });
        if (!pick.success || !pick.path) return;

        const info = await apiCall("/api/tools/inspect", "POST", { path: pick.path });
        if (!info.valid) {
            showToast(info.error || "目录无效，未能识别自动化工具", "#ef4444");
            return;
        }

        const newId = "tool_" + Math.random().toString(36).substring(2, 8);
        const newTool = {
            id: newId,
            root_dir: info.root_dir || pick.path,
            name: info.name || "新脚本工具",
            game_name: info.game_name || "未知游戏",
            adapter_id: info.adapter_id || "generic",
            cli_exec_path: info.cli_exec_path || "",
            cli_args: info.cli_args || "",
            gui_exec_path: info.gui_exec_path || "",
            gui_args: info.gui_args || "",
            external_log_path: info.external_log_path || "",
            web_ui_url: info.web_ui_url || "",
            emulator_dir: info.emulator_dir || appState.config.settings?.default_emulator_dir || "",
            auto_start_emulator: true,
            close_emulator_after: true,
            update: {
                method: info.update_method || "github_release",
                github_repo: info.github_repo || "",
                current_version: info.current_version || "未知",
                latest_version: "未知",
                auto_check: true,
                auto_apply: false
            },
            watchdog: {
                enabled: true,
                max_duration_minutes: 45,
                log_idle_minutes: 10,
                min_runtime_seconds: 5,
                on_stuck_policy: "terminate_and_next",
                max_retries: 1,
                kill_game_on_stuck: true,
                game_process_names: []
            }
        };

        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 默认展开
        showToast(`已纳管工具: ${newTool.name}`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("目录导入异常: " + e.message, "#ef4444");
    }
}

export async function addNewToolCard() {
    const newId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newId,
        name: "新建脚本",
        game_name: "",
        adapter_id: "generic",
        root_dir: "",
        cli_exec_path: "",
        cli_args: "",
        gui_exec_path: "",
        external_log_path: "",
        web_ui_url: "",
        update: {
            method: "github_release",
            github_repo: "",
            current_version: "未知",
            latest_version: "未知",
            auto_check: true,
            auto_apply: false
        },
        watchdog: {
            enabled: true,
            max_duration_minutes: 45,
            log_idle_minutes: 10,
            min_runtime_seconds: 5,
            on_stuck_policy: "terminate_and_next",
            max_retries: 1
        }
    };

    try {
        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 展开卡片
        showToast("已创建工具卡片，请配置路径与参数", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("新增失败: " + e.message, "#ef4444");
    }
}

export function buildToolPayloadFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return null;

    const payload = JSON.parse(JSON.stringify(existing));
    delete payload.effective_execution_mode;

    // 1. 运行参数与启动配置 (起停生命周期已交由所属游戏标签页统一管控)
    const cliArgsEl = document.getElementById(`tool_cli_args_${toolId}`);
    if (cliArgsEl) payload.cli_args = cliArgsEl.value.trim();

    const guiArgsEl = document.getElementById(`tool_gui_args_${toolId}`);
    if (guiArgsEl) payload.gui_args = guiArgsEl.value.trim();

    const emuIdxOverrideEl = document.getElementById(`tool_emu_idx_override_${toolId}`);
    if (emuIdxOverrideEl) {
        const rawIdx = emuIdxOverrideEl.value.trim();
        payload.emulator_index_override = rawIdx === "" ? null : (parseInt(rawIdx, 10) || 0);
    }

    // 2. 脚本防卡死与自愈策略 (Watchdog)
    const wdEnabledEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    if (wdEnabledEl) {
        if (!payload.watchdog) payload.watchdog = {};
        payload.watchdog.enabled = wdEnabledEl.checked;
        payload.watchdog.max_duration_minutes = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
        payload.watchdog.log_idle_minutes = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
        payload.watchdog.min_runtime_seconds = parseInt(document.getElementById(`tool_wd_min_rt_${toolId}`)?.value || "5", 10);
        payload.watchdog.max_retries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "1", 10);
        payload.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
        payload.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
        payload.watchdog.monitor_game_process = document.getElementById(`tool_wd_mon_game_${toolId}`)?.checked ?? true;
        payload.watchdog.enable_log_events = document.getElementById(`tool_wd_log_ev_${toolId}`)?.checked ?? true;
        payload.watchdog.block_action_mode = document.getElementById(`group_wd_block_mode_${toolId}`)?.getAttribute("data-val") || "soft_alert";
        payload.watchdog.game_restart_grace_seconds = parseInt(document.getElementById(`tool_wd_restart_grace_${toolId}`)?.value || "90", 10);
        payload.watchdog.resident_mode = document.getElementById(`tool_wd_resident_${toolId}`)?.checked ?? false;
        payload.watchdog.treat_game_exit_as_done = document.getElementById(`tool_wd_game_exit_done_${toolId}`)?.checked ?? false;
        const kwsRaw = document.getElementById(`tool_wd_blocked_kws_${toolId}`)?.value.trim() || "";
        payload.watchdog.log_blocked_keywords = kwsRaw ? kwsRaw.split(/[,，]+/).map(x => x.trim()).filter(Boolean) : [];
    }

    // 3. 程序与文件路径绑定
    const rootDirEl = document.getElementById(`tool_root_dir_${toolId}`);
    if (rootDirEl) payload.root_dir = rootDirEl.value.trim();

    const cliPathEl = document.getElementById(`tool_cli_path_${toolId}`);
    if (cliPathEl) payload.cli_exec_path = cliPathEl.value.trim();

    const guiPathEl = document.getElementById(`tool_gui_path_${toolId}`);
    if (guiPathEl) payload.gui_exec_path = guiPathEl.value.trim();

    const extLogEl = document.getElementById(`tool_ext_log_${toolId}`);
    if (extLogEl) payload.external_log_path = extLogEl.value.trim();

    // 4. 高级属性与项目元数据
    const nameEl = document.getElementById(`tool_name_${toolId}`);
    if (nameEl) payload.name = nameEl.value.trim() || payload.name;

    if (document.getElementById(`tool_game_id_${toolId}`)) {
        payload.game_id = getGabSelectVal(`tool_game_id_${toolId}`);
        const matchedGame = (appState.config.games || []).find(g => g.id === payload.game_id);
        payload.game_name = matchedGame ? matchedGame.name : (payload.game_id || "");
    }

    const repoEl = document.getElementById(`tool_repo_${toolId}`);
    if (repoEl) {
        if (!payload.update) payload.update = {};
        payload.update.github_repo = repoEl.value.trim();
    }

    const webUrlEl = document.getElementById(`tool_web_url_${toolId}`);
    if (webUrlEl) payload.web_ui_url = webUrlEl.value.trim();

    return payload;
}

export async function onToolGameChange(toolId, newGameId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return;
    const oldGameId = existing.game_id;
    existing.game_id = newGameId;
    const matchedGame = (appState.config.games || []).find(g => g.id === newGameId);
    existing.game_name = matchedGame ? matchedGame.name : (newGameId || "");

    try {
        await apiCall("/api/tools", "POST", existing);
        showToast(`已将脚本 [${existing.name}] 变更至【${existing.game_name || "未归类"}】`, "#10b981");
        if (newGameId) {
            uiState.currentActiveGameId = newGameId;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else if (oldGameId) {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }
        await refreshState();
    } catch (e) {
        showToast("更改所属游戏失败: " + e.message, "#ef4444");
    }
}

export async function saveToolConfigFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    const payload = buildToolPayloadFromCard(toolId);
    if (!existing || !payload) {
        showToast("未找到该工具配置项", "#ef4444");
        return;
    }

    try {
        await apiCall("/api/tools", "POST", payload);
        showToast(`已保存 [${payload.name}] 配置`, "#10b981");
        // 若更改了所属游戏，自动切换到目标游戏标签页，让用户直观看到移动后的脚本
        if (payload.game_id && payload.game_id !== existing.game_id) {
            uiState.currentActiveGameId = payload.game_id;
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        } else if (!payload.game_id && existing.game_id) {
            uiState.currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
        }
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}


export function buildToolGithubVersionUrl(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const repoInput = document.getElementById(`tool_repo_${toolId}`);
    let repoRaw = (repoInput ? repoInput.value : (tool?.update?.github_repo || "")).trim();
    if (!repoRaw) return "";

    repoRaw = repoRaw
        .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
        .replace(/\.git$/i, "")
        .replace(/^\/+|\/+$/g, "");
    const repoParts = repoRaw.split("/").filter(Boolean);
    if (repoParts.length < 2) return "";
    const ownerRepo = `${repoParts[0]}/${repoParts[1]}`;
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(ownerRepo)) return "";

    const latestVer = (tool?.update?.latest_version || "").trim();
    if (!latestVer || latestVer === "未检测" || latestVer === "未知") {
        return `https://github.com/${ownerRepo}/releases`;
    }
    if (latestVer.startsWith("git@")) {
        const sha = latestVer.slice(4).split(/\s+/)[0].trim();
        if (/^[0-9a-fA-F]{7,40}$/.test(sha)) {
            return `https://github.com/${ownerRepo}/commit/${sha}`;
        }
        return `https://github.com/${ownerRepo}/commits`;
    }
    return `https://github.com/${ownerRepo}/releases/tag/${encodeURIComponent(latestVer)}`;
}

export async function openToolGithubVersion(toolId) {
    const url = buildToolGithubVersionUrl(toolId);
    if (!url) {
        showToast("请先在「基础属性」中填写有效的 GitHub 仓库 (owner/repo)", "#f59e0b");
        return;
    }

    const isLocalHost = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(window.location.hostname);
    if (!isLocalHost) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
    }

    try {
        await apiCall("/api/system/open-url", "POST", { url });
    } catch (e) {
        showToast("打开浏览器失败: " + e.message, "#ef4444");
    }
}
