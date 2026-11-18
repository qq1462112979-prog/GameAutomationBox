import { appState, uiState, collapseMemory, saveCollapseMemory, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, escapeRegex, showToast, showConfirmDialog, openModal, closeModal, getAdapterDisplayName, pickFolderForField, pickFileForField, resolveToolExecutionMode, buildCliCacheKey, getExecutionModeMeta } from "../core/utils.js";
import { getGabSelectVal, setGabSelectVal, renderGabSelectHtml } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderAdapterContractHtml } from "../ui/adapter_contract.js";
import { renderPipeline, renderSchedules, renderHeaderAndBadges, renderLiveCockpit } from "./dashboard.js";
import { getGameFallbackIconHtml } from "./tools_cockpit.js";
import { buildToolPayloadFromCard } from "./tool_actions.js";

export let gameExecPreviewTimer = null;

export function onModalGameExecPathInput() {
    clearTimeout(gameExecPreviewTimer);
    gameExecPreviewTimer = setTimeout(() => {
        refreshModalGameIconPreview();
    }, 250);
}

export function refreshModalGameIconPreview() {
    const previewEl = document.getElementById("modalGameIconPreview");
    const hintEl = document.getElementById("modalGameIconHint");
    if (!previewEl) return;

    const execPath = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const androidPkg = (document.getElementById("modalGameAndroidPkg")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const iconKey = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const gameName = (document.getElementById("modalGameName")?.value || "").trim();
    const fallbackHtml = getGameFallbackIconHtml({ icon_key: iconKey, name: gameName }, false);

    if (!execPath && !androidPkg) {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = "填入本地图标路径或关联 Android 包名后自动读取游戏图标";
            hintEl.style.color = "var(--text-secondary)";
        }
        return;
    }

    const iconUrl = `${buildGameIconUrl(execPath, androidPkg, emuDir, 64)}&_t=${Date.now()}`;
    const img = document.createElement("img");
    img.alt = "图标预览";
    img.onload = () => {
        if (hintEl) {
            hintEl.textContent = execPath ? "已直读该路径可执行文件图标" : `已加载缓存的包名图标 (${androidPkg})`;
            hintEl.style.color = "#10b981";
        }
    };
    img.onerror = () => {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = androidPkg && !execPath
                ? "暂未缓存该包名图标，点击「扫描包名」关联可自动从模拟器提取"
                : "未找到目标文件或无可提取图标，将使用默认图标";
            hintEl.style.color = "#f59e0b";
        }
    };
    img.src = iconUrl;
    previewEl.innerHTML = "";
    previewEl.appendChild(img);
}

export async function pickGameExecForModal() {
    const curVal = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    let initDir = "";
    if (curVal) {
        const idx = Math.max(curVal.lastIndexOf("\\"), curVal.lastIndexOf("/"));
        initDir = idx > 0 ? curVal.substring(0, idx) : curVal;
    } else if (emuDir) {
        initDir = emuDir;
    }

    const pick = await apiCall("/api/dialog/pick", "POST", {
        mode: "file",
        initial_dir: initDir,
        title: "选择游戏可执行文件或快捷方式",
        filetypes: [
            ["可执行文件与图标", "*.exe;*.lnk;*.ico;*.png"],
            ["所有文件", "*.*"]
        ]
    });
    if (pick.success && pick.path) {
        const inputEl = document.getElementById("modalGameExecPath");
        if (inputEl) inputEl.value = pick.path;
        refreshModalGameIconPreview();

        const procInput = document.getElementById("modalGameProcesses");
        if (procInput && !procInput.value.trim() && pick.path.toLowerCase().endsWith(".exe")) {
            const sepIdx = Math.max(pick.path.lastIndexOf("\\"), pick.path.lastIndexOf("/"));
            const exeName = sepIdx >= 0 ? pick.path.substring(sepIdx + 1) : pick.path;
            if (exeName) procInput.value = exeName;
        }
    }
}

export function openCreateGameModal() {
    document.getElementById("gameModalTitle").textContent = "新建游戏";
    document.getElementById("modalGameId").value = "";
    document.getElementById("modalGameIconKey").value = "generic";
    document.getElementById("modalGameName").value = "";
    document.getElementById("modalGameExecPath").value = "";
    setGabSelectVal("modalGamePlatform", "emulator", true);
    document.getElementById("modalGameEmuDir").value = "";
    document.getElementById("modalGameEmuIndex").value = 0;
    const pkgEl = document.getElementById("modalGameAndroidPkg");
    const adbEl = document.getElementById("modalGameAdbAddr");
    if (pkgEl) pkgEl.value = "";
    if (adbEl) adbEl.value = "";
    const pkgListEl = document.getElementById("modalGamePkgList");
    if (pkgListEl) { pkgListEl.style.display = "none"; pkgListEl.innerHTML = ""; }
    document.getElementById("modalGameProcesses").value = "";
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

export function openEditGameModal(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    document.getElementById("gameModalTitle").textContent = "编辑游戏";
    document.getElementById("modalGameId").value = game.id;
    document.getElementById("modalGameIconKey").value = game.icon_key || "generic";
    document.getElementById("modalGameName").value = game.name || "";
    document.getElementById("modalGameExecPath").value = game.game_exec_path || "";
    setGabSelectVal("modalGamePlatform", game.platform || "emulator", true);
    document.getElementById("modalGameEmuDir").value = game.emulator_dir || "";
    document.getElementById("modalGameEmuIndex").value = game.emulator_index ?? 0;
    const pkgEl = document.getElementById("modalGameAndroidPkg");
    const adbEl = document.getElementById("modalGameAdbAddr");
    if (pkgEl) pkgEl.value = game.android_package || "";
    if (adbEl) adbEl.value = game.adb_address || "";
    const pkgListEl = document.getElementById("modalGamePkgList");
    if (pkgListEl) { pkgListEl.style.display = "none"; pkgListEl.innerHTML = ""; }
    document.getElementById("modalGameProcesses").value = (game.game_process_names || []).join(", ");
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

export function onGamePlatformChange() {
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const emuRow = document.getElementById("modalGameEmuRow");
    if (emuRow) {
        emuRow.style.display = platform === "emulator" ? "block" : "none";
    }
    const execLabel = document.getElementById("modalGameExecLabel");
    if (execLabel) {
        execLabel.textContent = platform === "pc"
            ? "游戏路径 (可执行文件，用于启动与读取图标)"
            : "游戏图标 / 备用快捷方式路径 (选填)";
    }
    const execInput = document.getElementById("modalGameExecPath");
    if (execInput) {
        execInput.placeholder = platform === "pc"
            ? "如 D:\\Games\\ZenlessZoneZero\\ZenlessZoneZero.exe"
            : "如 D:\\Icons\\fgo.ico 或桌面快捷方式 (.lnk / .exe)";
    }
    const iconHint = document.getElementById("modalGameIconHint");
    if (iconHint) {
        iconHint.textContent = platform === "pc"
            ? "填入 .exe / .lnk / .ico 路径后自动读取图标并作为 PC 启动入口"
            : "模拟器游戏将优先通过下方「模拟器目录 + 实例索引 + Android 包名」启动，此处仅用于读取游戏图标";
    }
}

export async function scanEmulatorPackagesForModal() {
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const emuIdx = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const adbAddr = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    const listBox = document.getElementById("modalGamePkgList");
    const btn = document.getElementById("btnScanEmuPkgs");

    if (!emuDir && !adbAddr) {
        showToast("请先填写模拟器目录或自定义 ADB 地址", "#f59e0b");
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = "扫描中..."; }
    try {
        const qs = new URLSearchParams({
            emu_dir: emuDir,
            index: String(emuIdx),
            adb_address: adbAddr,
        });
        const res = await apiCall(`/api/emulators/packages?${qs.toString()}`, "GET");
        if (!res.success) {
            showToast(res.error || "扫描包名失败", "#ef4444");
            if (listBox) listBox.style.display = "none";
            return;
        }
        const pkgs = res.packages || [];
        const fg = res.foreground || "";
        if (!listBox) return;

        if (pkgs.length === 0) {
            listBox.innerHTML = `<div class="emu-pkg-empty">未在模拟器 (${escapeHtml(res.adb_address || "")}) 中发现第三方应用包名</div>`;
            listBox.style.display = "block";
            return;
        }

        listBox.innerHTML = `
            <div class="emu-pkg-header">
                <span>选择要关联的游戏包 (${escapeHtml(res.adb_address || "")})</span>
                <button type="button" class="emu-pkg-close" onclick="document.getElementById('modalGamePkgList').style.display='none'">收起</button>
            </div>
            <div class="emu-pkg-list">
                ${pkgs.map(p => {
                    const isFg = fg && p === fg;
                    const badge = isFg
                        ? `<span class="emu-pkg-fg-badge"><span class="emu-pkg-fg-dot"></span>当前前台</span>`
                        : `<span class="emu-pkg-action">关联</span>`;
                    return `<button type="button" class="emu-pkg-item" onclick="selectScannedPackage('${encodeURIComponent(p)}')">
                        <span class="emu-pkg-name">${escapeHtml(p)}</span>
                        ${badge}
                    </button>`;
                }).join("")}
            </div>
        `;
        listBox.style.display = "block";
    } catch (e) {
        showToast("扫描包名异常: " + e.message, "#ef4444");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "扫描包名"; }
    }
}

export async function selectScannedPackage(rawPkg) {
    let pkg = rawPkg || "";
    try { pkg = decodeURIComponent(pkg); } catch {}
    const input = document.getElementById("modalGameAndroidPkg");
    if (input) input.value = pkg;
    const listBox = document.getElementById("modalGamePkgList");
    if (listBox) listBox.style.display = "none";
    showToast(`已关联游戏包名: ${pkg}`, "#10b981");

    // 静默从模拟器 APK 提取图标并持久化缓存，成功后刷新图标预览
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const emuIdx = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const adbAddr = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    try {
        const res = await apiCall("/api/emulators/extract-icon", "POST", {
            emu_dir: emuDir,
            index: emuIdx,
            adb_address: adbAddr,
            android_package: pkg,
        });
        if (res && res.success) {
            refreshModalGameIconPreview();
        } else {
            const hintEl = document.getElementById("modalGameIconHint");
            if (hintEl && res?.error) {
                hintEl.textContent = res.error;
                hintEl.style.color = "#f59e0b";
            }
        }
    } catch {
        refreshModalGameIconPreview();
    }
}

export async function confirmSaveGameModal() {
    const id = document.getElementById("modalGameId").value.trim();
    const name = document.getElementById("modalGameName").value.trim();
    if (!name) {
        showToast("游戏名称不能为空", "#ef4444");
        return;
    }
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const icon_key = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const game_exec_path = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emulator_dir = document.getElementById("modalGameEmuDir").value.trim();
    const emulator_index = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
    const android_package = (document.getElementById("modalGameAndroidPkg")?.value || "").trim();
    const adb_address = (document.getElementById("modalGameAdbAddr")?.value || "").trim();
    const procRaw = document.getElementById("modalGameProcesses").value.trim();
    const game_process_names = procRaw ? procRaw.split(/[,，\s]+/).filter(Boolean) : [];
    const existingGame = id ? (appState.config.games || []).find(g => g.id === id) : null;
    const process_policy = existingGame ? existingGame.process_policy : "standard";
    const policy_custom_config = existingGame ? (existingGame.policy_custom_config || {}) : {};

    const payload = {
        id: id || undefined,
        name: name,
        platform: platform,
        icon_key: icon_key,
        game_exec_path: game_exec_path,
        emulator_dir: emulator_dir,
        emulator_index: emulator_index,
        android_package: android_package,
        adb_address: adb_address,
        game_process_names: game_process_names,
        process_policy: process_policy,
        policy_custom_config: policy_custom_config
    };

    try {
        const res = await apiCall("/api/games", "POST", payload);
        if (res.success) {
            showToast("游戏条目保存成功", "#10b981");
            closeModal("gameModal");
            await refreshState();
        } else {
            showToast(res.error || "保存游戏条目失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function launchGameClient(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const label = game ? game.name : "游戏";
    showToast(`正在启动【${label}】...`, "#3b82f6");
    try {
        const res = await apiCall(`/api/games/${encodeURIComponent(gameId)}/launch`, "POST");
        if (res.success) {
            showToast(res.message || `已启动【${label}】`, res.already_running ? "#3b82f6" : "#10b981");
        } else {
            showToast(res.error || res.detail || `启动【${label}】失败`, "#ef4444");
        }
    } catch (e) {
        showToast(`启动【${label}】失败: ${e.message}`, "#ef4444");
    }
}

export async function deleteGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const childTools = (appState.config.tools || []).filter(t => t.game_id === gameId);
    let msg = `确定要删除游戏【${game.name}】吗？`;
    if (childTools.length > 0) {
        msg += ` 此游戏下还关联了 ${childTools.length} 个脚本工具，删除后这些脚本将移至未归类分组。`;
    }

    const ok = await showConfirmDialog({
        title: "删除游戏条目",
        message: msg,
        confirmText: "确认删除",
        isDanger: true
    });
    if (!ok) return;

    try {
        const res = await apiCall(`/api/games/${gameId}?delete_tools=false`, "DELETE");
        if (res.success) {
            showToast(`已删除游戏条目【${game.name}】`, "#10b981");
            if (uiState.currentActiveGameId === gameId) {
                const remaining = (appState.config.games || []).filter(g => g.id !== gameId);
                uiState.currentActiveGameId = remaining.length > 0 ? remaining[0].id : (childTools.length > 0 ? "uncategorized" : "");
                localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
            }
            await refreshState();
        } else {
            showToast(res.error || "删除失败", "#ef4444");
        }
    } catch (e) {
        showToast("删除操作失败: " + e.message, "#ef4444");
    }
}

export async function addToolToGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const gameName = game ? game.name : "";
    const newToolId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newToolId,
        name: `${gameName ? gameName.split(/[\s(]/)[0] : '游戏'}新脚本`,
        game_id: gameId,
        game_name: gameName,
        adapter_id: "generic",
        root_dir: "",
        cli_exec_path: "",
        cli_args: ""
    };

    try {
        const res = await apiCall("/api/tools", "POST", newTool);
        if (res.success) {
            showToast(`已在【${gameName || '该游戏'}】下添加新脚本`, "#10b981");
            await refreshState();
            setCollapsibleState(`tool_card_${newToolId}`, false);
            setCollapsibleState(`sub_tool_paths_${newToolId}`, false);
            document.getElementById(`tool_card_${newToolId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        } else {
            showToast(res.error || "添加脚本失败", "#ef4444");
        }
    } catch (e) {
        showToast("添加失败: " + e.message, "#ef4444");
    }
}


export function isFlagPresentInArgs(argsStr, flagsInput) {
    if (!argsStr || !flagsInput) return false;
    const flags = (typeof flagsInput === "string")
        ? flagsInput.split(",").map(f => f.trim()).filter(Boolean)
        : [flagsInput];
    return flags.some(f => {
        const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "i");
        return pattern.test(argsStr);
    });
}

export function toggleArgFlag(toolId, flagsStr, defaultFlag, isChecked) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    let cur = input.value.trim();
    const flags = (flagsStr || "").split(",").map(f => f.trim()).filter(Boolean);

    if (isChecked) {
        if (!isFlagPresentInArgs(cur, flagsStr)) {
            const flagToAdd = defaultFlag || flags[0] || "";
            if (flagToAdd) {
                input.value = cur ? `${cur} ${flagToAdd}` : flagToAdd;
            }
        }
    } else {
        flags.forEach(f => {
            const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "gi");
            cur = cur.replace(pattern, " ").trim().replace(/\s{2,}/g, " ");
        });
        input.value = cur;
    }
}

export function syncCheckboxesFromInput(toolId) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    const val = input.value;
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (!container) return;
    const checkboxes = container.querySelectorAll("input[type='checkbox'][data-flags]");
    checkboxes.forEach(cb => {
        const flagsStr = cb.getAttribute("data-flags");
        cb.checked = isFlagPresentInArgs(val, flagsStr);
    });
}


export const cliInspectionCache = new Map();

export function getCliInspectionFromStorage(cacheKey) {
    if (cliInspectionCache.has(cacheKey)) {
        return cliInspectionCache.get(cacheKey);
    }
    try {
        const raw = localStorage.getItem(`gab_cli_cache_${cacheKey}`);
        if (raw) {
            const parsed = JSON.parse(raw);
            cliInspectionCache.set(cacheKey, parsed);
            return parsed;
        }
    } catch (e) {}
    return null;
}

export function saveCliInspectionToStorage(cacheKey, data) {
    cliInspectionCache.set(cacheKey, data);
    try {
        localStorage.setItem(`gab_cli_cache_${cacheKey}`, JSON.stringify(data));
    } catch (e) {}
}

export async function initCliChecklistForTool(tool, forceRefresh = false, allowProbe = false) {
    const execMode = resolveToolExecutionMode(tool);
    if (execMode === "gui_observe") return null;

    const container = document.getElementById(`tool_cli_checklist_${tool.id}`);
    const presetsEl = document.getElementById(`tool_cli_presets_${tool.id}`);
    if (!container) return null;

    const cacheKey = buildCliCacheKey(tool);

    try {
        let res = null;
        if (!forceRefresh) {
            res = getCliInspectionFromStorage(cacheKey);
        }

        if (!res) {
            if (!allowProbe && !forceRefresh) {
                // 不触发任何命令行真实进程调用，仅拉取适配器规范中预声明的静态参数
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: false,
                    execution_mode_override: tool.execution_mode_override || ""
                });
                const options = res.options || [];
                if (options.length === 0) {
                    if (presetsEl) presetsEl.innerHTML = "";
                    if (res.execution_mode === "config_driven" || execMode === "config_driven") {
                        container.innerHTML = `<div class="u-pc-d8575b">当前为配置驱动模式，通常无需额外命令行参数。</div>`;
                    } else if (res.supports_help_probe === false || res.probe_status === "skipped_gui_binary" || res.probe_status === "disabled_by_adapter") {
                        container.innerHTML = `<div class="u-pc-d8575b">${escapeHtml(res.probe_message || "当前工具已禁用后台 --help 探测，如需参数可手动填写。")}</div>`;
                    } else {
                        container.innerHTML = `
                            <div class="u-pc-6dca1c">
                                <span>未缓存参数对照表，可点击右侧「探测」</span>
                                <button type="button" class="btn btn-sm u-pc-0e0671" onclick="refreshCliOptionsForTool('${tool.id}')">探测参数</button>
                            </div>
                        `;
                    }
                    return res;
                }
            } else {
                // 用户显式点击了「刷新」或「保存并探测」
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: true,
                    execution_mode_override: tool.execution_mode_override || ""
                });
                saveCliInspectionToStorage(cacheKey, res);
            }
        }

        if (presetsEl) {
            const presets = res.presets || [];
            presetsEl.innerHTML = presets.map(p => `
                <button type="button" class="btn btn-sm u-pc-be41c6" title="${escapeHtml(p.desc || '')}" onclick="applyPresetToInput('tool_cli_args_${tool.id}', '${escapeHtml(p.args)}', '${escapeHtml(p.name)}'); syncCheckboxesFromInput('${tool.id}');">
                    <span class="u-pc-3b31e0">+</span> <span>${escapeHtml(p.name)}</span>
                </button>
            `).join("");
        }
        const options = res.options || [];
        if (options.length === 0) {
            if (res.raw_help) {
                container.innerHTML = `<pre class="u-pc-93e63f">${escapeHtml(res.raw_help)}</pre>`;
            } else if (res.probe_message) {
                container.innerHTML = `<div class="u-pc-d8575b">${escapeHtml(res.probe_message)}</div>`;
            } else if (res.execution_mode === "config_driven" || execMode === "config_driven") {
                container.innerHTML = `<div class="u-pc-d8575b">当前为配置驱动模式，无需强制填写 CLI 参数。</div>`;
            } else {
                container.innerHTML = `<div class="u-pc-d8575b">该程序无需额外命令行参数或为纯图形客户端。</div>`;
            }
            return res;
        }

        const currentArgs = (document.getElementById(`tool_cli_args_${tool.id}`)?.value || tool.cli_args || "");
        container.innerHTML = options.map(opt => {
            const aliasList = [opt.flag, opt.short, opt.long].filter(Boolean);
            const flagsStr = aliasList.join(",");
            const defaultFlag = opt.long || opt.flag || opt.short || "";
            const isChecked = isFlagPresentInArgs(currentArgs, flagsStr);
            const subTag = opt.kind === "subcommand" ? `<span class="tag tag-primary u-pc-3acb29">子命令</span>` : "";
            const recTag = opt.recommended ? `<span class="tag tag-active u-pc-3acb29">推荐</span>` : "";
            return `
            <label class="cli-option-check-item">
                <input type="checkbox" data-flags="${escapeHtml(flagsStr)}" data-default="${escapeHtml(defaultFlag)}" ${isChecked ? 'checked' : ''} onchange="toggleArgFlag('${tool.id}', '${escapeHtml(flagsStr)}', '${escapeHtml(defaultFlag)}', this.checked)">
                <span class="cli-option-code">${escapeHtml(opt.display || defaultFlag)}${subTag}${recTag}</span>
                <span class="cli-option-desc">${escapeHtml(opt.desc || "")}</span>
            </label>`;
        }).join("");
        return res;
    } catch (e) {
        container.innerHTML = `<div class="u-pc-d8575b">获取参数对照表异常: ${escapeHtml(e.message)}</div>`;
        return null;
    }
}

export async function refreshCliOptionsForTool(toolId, overrideAdapterId = null) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const cliPath = document.getElementById(`tool_cli_path_${toolId}`)?.value || (tool && tool.cli_exec_path) || "";
    const adapterId = overrideAdapterId || (tool && tool.adapter_id) || "generic";
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value || (tool && tool.root_dir) || "";
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (container) {
        container.innerHTML = `<div class="u-pc-cd4144">正在探测可用参数 (可能短暂拉起探测进程)...</div>`;
    }
    const res = await initCliChecklistForTool({
        id: toolId,
        cli_exec_path: cliPath,
        gui_exec_path: tool?.gui_exec_path || "",
        adapter_id: adapterId,
        root_dir: rootDir,
        cli_args: document.getElementById(`tool_cli_args_${toolId}`)?.value || "",
        execution_mode_override: tool?.execution_mode_override || ""
    }, true, true);
    if (res && (res.probe_status === "skipped_gui_binary" || res.probe_status === "skipped_gui_mode" || res.probe_status === "disabled_by_adapter")) {
        showToast(res.probe_message || "已安全跳过 --help 探测", "#f59e0b");
    } else {
        showToast(res?.probe_message || "参数对照表探测完成并已缓存", "#10b981");
    }
}

export function applyPresetToInput(inputId, argsVal, presetName) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = argsVal;
    showToast(`已应用参数预设: ${presetName}`, "#10b981");
}

export function renderCliOptionsForContainer(presetsElId, optionsElId, inputElId, res) {
    const presetsEl = document.getElementById(presetsElId);
    const optionsEl = document.getElementById(optionsElId);
    const presets = res?.presets || [];
    const options = res?.options || [];
    const execMode = res?.execution_mode || "cli";

    if (presetsEl) {
        presetsEl.innerHTML = presets.map(p => `
            <button type="button" class="btn btn-sm add-step-preset-btn" title="${escapeHtml(p.desc || '')}" onclick="applyPresetToInput('${escapeHtml(inputElId)}', '${escapeHtml(p.args || '')}', '${escapeHtml(p.name || '')}')">
                <span>+ ${escapeHtml(p.name || '')}</span>
            </button>
        `).join("");
    }

    if (optionsEl) {
        if (options.length === 0) {
            if (execMode === "gui_observe") {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">纯 GUI 观测模式，通常无需命令行参数，直接以默认空参启动即可。</div>`;
            } else if (execMode === "config_driven") {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">配置驱动模式，通常无需命令行参数（由工具配置文件控制）。</div>`;
            } else {
                optionsEl.innerHTML = `<div class="add-step-empty-hint">${escapeHtml(res?.probe_message || "暂无预声明 CLI 参数对照项，可直接手动输入。")}</div>`;
            }
            return;
        }
        optionsEl.innerHTML = options.map(opt => {
            const flag = opt.long || opt.flag || opt.short || "";
            const subTag = opt.kind === "subcommand" ? `<span class="tag tag-primary u-pc-3acb29">子命令</span>` : "";
            return `
            <div class="add-step-opt-item" onclick="applyPresetToInput('${escapeHtml(inputElId)}', '${escapeHtml(flag)}', '${escapeHtml(opt.display || flag)}')">
                <span class="add-step-opt-code">${escapeHtml(opt.display || flag)}${subTag}</span>
                <span class="add-step-opt-desc">${escapeHtml(opt.desc || "")}</span>
            </div>`;
        }).join("");
    }
}


export function renderModalAdapterContractHtml(ad) {
    return renderAdapterContractHtml(ad, { showHeader: true, compact: true });
}

export async function previewSelectedAdapterInModal(adapterId) {
    const box = document.getElementById("modalAdapterContractBox");
    if (!box) return;
    if (adapterId === "__auto__") {
        box.innerHTML = `
        <div class="card adapter-modal-auto-card">
            <div class="adapter-contract-header-top">
                <div class="adapter-contract-title">自动识别匹配适配器</div>
                <span class="tag tag-primary">AUTO MATCH</span>
            </div>
            <div class="adapter-contract-desc">
                点击「保存并探测」后，系统将根据上方探测根目录中的特征文件自动匹配评分最高的已注册适配器（未命中专属特征时自动回退至通用标准适配器），并立即探测回填 CLI/GUI 入口、默认参数、Web 地址与版本号。
            </div>
        </div>`;
        return;
    }
    box.innerHTML = `<div class="adapter-modal-loading">正在加载适配器详情...</div>`;
    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId || "generic")}`);
        box.innerHTML = renderModalAdapterContractHtml(res.adapter || {});
    } catch (e) {
        box.innerHTML = `<div class="adapter-modal-error">读取适配器详情失败: ${escapeHtml(e.message)}</div>`;
    }
}

export async function applyAdapterSelectionFromModal(toolId) {
    const payload = buildToolPayloadFromCard(toolId);
    if (!payload) return;

    const chosenVal = getGabSelectVal("modalToolAdapterSelect") || "generic";
    const modeOverride = getGabSelectVal("modalToolExecModeOverride") || "";
    const rootDirInput = document.getElementById("modalAdapterRootDir");
    const rootDir = (rootDirInput ? rootDirInput.value : payload.root_dir || "").trim();
    payload.execution_mode_override = modeOverride;

    if (!rootDir) {
        if (chosenVal === "__auto__") {
            showToast("自动识别需要先填写或选择探测根目录", "#ef4444");
            rootDirInput?.focus();
            return;
        }
        payload.adapter_id = chosenVal;
        try {
            await apiCall("/api/tools", "POST", payload);
            closeModal("adapterModal");
            const modeSuffix = modeOverride ? `，单卡模式已覆盖为 ${getExecutionModeMeta(modeOverride).shortLabel}` : "（未设置根目录，暂未探测路径）";
            showToast(`已切换为 [${getAdapterDisplayName(chosenVal)}]${modeSuffix}`, "#10b981");
            await refreshState();
        } catch (e) {
            showToast("保存适配器失败: " + e.message, "#ef4444");
        }
        return;
    }

    showToast("正在应用适配器并探测目录...", "#3b82f6");
    try {
        const info = await apiCall("/api/tools/inspect", "POST", {
            path: rootDir,
            adapter_id: chosenVal === "__auto__" ? null : chosenVal
        });
        if (!info.valid) {
            showToast(info.error || "目录探测失败，请检查根目录路径", "#ef4444");
            return;
        }

        const prevAdapterId = payload.adapter_id || "generic";
        payload.root_dir = info.root_dir || rootDir;
        payload.adapter_id = info.adapter_id || (chosenVal === "__auto__" ? "generic" : chosenVal);

        if (info.name) {
            const curName = (payload.name || "").trim();
            const isDefaultName = !curName || curName === "新建脚本" || curName === "新脚本工具" || curName === "新建自定义工具" || curName.endsWith("新脚本");
            if (isDefaultName) {
                payload.name = info.name;
            }
        }
        if (info.cli_exec_path) payload.cli_exec_path = info.cli_exec_path;
        if (info.cli_args !== undefined) payload.cli_args = info.cli_args;
        if (info.gui_exec_path) payload.gui_exec_path = info.gui_exec_path;
        if (info.gui_args !== undefined) payload.gui_args = info.gui_args;
        if (info.external_log_path !== undefined) payload.external_log_path = info.external_log_path;
        if (info.web_ui_url) {
            payload.web_ui_url = info.web_ui_url;
        } else if (prevAdapterId !== payload.adapter_id && payload.adapter_id !== "generic") {
            payload.web_ui_url = "";
        }
        if (info.require_admin !== undefined) payload.require_admin = Boolean(info.require_admin);

        if (!payload.update) payload.update = {};
        if (info.github_repo) payload.update.github_repo = info.github_repo;
        if (info.update_method) payload.update.method = info.update_method;
        if (info.current_version && info.current_version !== "未知") {
            payload.update.current_version = info.current_version;
        }

        if (info.cli_options || info.cli_presets || info.cli_probe_message) {
            const newKey = buildCliCacheKey({
                id: toolId,
                cli_exec_path: payload.cli_exec_path || "",
                adapter_id: payload.adapter_id || "",
                root_dir: payload.root_dir || "",
                execution_mode_override: payload.execution_mode_override || ""
            });
            const effMode = modeOverride || info.execution_mode || "cli";
            if (typeof saveCliInspectionToStorage === "function") {
                saveCliInspectionToStorage(newKey, {
                    success: true,
                    execution_mode: effMode,
                    probe_status: modeOverride === "gui_observe" ? "skipped_gui_mode" : (info.cli_probe_status || "not_run"),
                    probe_message: modeOverride === "gui_observe" ? "当前卡片已切换为纯 GUI 观测覆盖模式" : (info.cli_probe_message || ""),
                    presets: info.cli_presets || [],
                    options: info.cli_options || [],
                    subcommands: info.cli_subcommands || [],
                    raw_help: ""
                });
            }
        }

        await apiCall("/api/tools", "POST", payload);
        closeModal("adapterModal");
        showToast(`已切换为 [${getAdapterDisplayName(payload.adapter_id)}] 并完成探测保存`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存并探测失败: " + e.message, "#ef4444");
    }
}

export async function openAdapterSettings(toolId) {
    uiState.currentAdapterToolId = toolId;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const modal = document.getElementById("adapterModal");
    const body = document.getElementById("adapterModalBody");
    const titleEl = document.getElementById("adapterModalTitle");
    if (!modal || !body) {
        showToast("未找到适配器弹窗组件，请刷新页面", "#ef4444");
        return;
    }
    if (titleEl) {
        titleEl.textContent = `[${tool ? tool.name : toolId}] 适配器`;
    }

    const toolAdapterId = tool?.adapter_id || "generic";
    const cardRootDir = (document.getElementById(`tool_root_dir_${toolId}`)?.value || tool?.root_dir || "").trim();
    const adapterList = (appState.adapters && appState.adapters.length > 0)
        ? appState.adapters
        : [{ adapter_id: "generic", name: "通用标准脚本适配器" }];

    const adapterOptions = [
        { value: "__auto__", label: "自动识别 (按目录特征匹配)" },
        ...adapterList.map(a => ({
            value: a.adapter_id,
            label: a.name || a.adapter_id
        }))
    ];
    if (!adapterOptions.some(o => o.value === toolAdapterId)) {
        adapterOptions.push({ value: toolAdapterId, label: toolAdapterId });
    }
    const currentOverride = String(tool?.execution_mode_override || "").trim().toLowerCase();
    const execModeOverrideOptions = [
        { value: "", label: "跟随适配器契约默认 (推荐)" },
        { value: "cli", label: "CLI 模式 · 命令行参数驱动" },
        { value: "config_driven", label: "配置驱动 · 无参直起" },
        { value: "gui_observe", label: "纯 GUI 观测 · 图形窗口与日志监控" }
    ];

    body.innerHTML = `
    <div class="card u-pc-e2d6ac">
        <div class="u-pc-ad1f7e">
            <div class="u-pc-ffb91b">绑定适配器</div>
            <div class="u-pc-5dc26b">
                ${renderGabSelectHtml("modalToolAdapterSelect", adapterOptions, toolAdapterId, (val) => previewSelectedAdapterInModal(val), "width:100%;", "compact")}
            </div>
        </div>
        <div class="u-pc-ad1f7e">
            <div class="u-pc-ffb91b">探测根目录</div>
            <div class="input-group u-pc-5dc26b">
                <input id="modalAdapterRootDir" class="input u-pc-a239ee" value="${escapeHtml(cardRootDir)}" placeholder="如 D:\\Tools\\MyScript（保存选择后将立即触发探测）">
                <button class="btn-icon u-pc-7bed4d" onclick="pickFolderForField('modalAdapterRootDir')" title="浏览目录">${ICONS.folder}</button>
            </div>
        </div>
        <div class="u-pc-ad1f7e">
            <div class="u-pc-ffb91b">单卡执行模式</div>
            <div class="u-pc-5dc26b">
                ${renderGabSelectHtml("modalToolExecModeOverride", execModeOverrideOptions, currentOverride, null, "width:100%;", "compact")}
            </div>
        </div>
    </div>

    <div class="u-pc-157a9c" id="modalAdapterContractBox">
        <div class="u-pc-162c51">正在读取适配器信息...</div>
    </div>

    <div class="u-pc-7954e8">
        <button class="btn" onclick="const sel = getGabSelectVal('modalToolAdapterSelect'); const targetId = (!sel || sel === '__auto__') ? '${escapeHtml(toolAdapterId)}' : sel; closeModal('adapterModal'); openAdapterCenterModal(targetId);">前往适配器中心编辑</button>
        <div class="u-pc-1732ea">
            <button class="btn" onclick="closeModal('adapterModal')">取消</button>
            <button class="btn btn-primary" onclick="applyAdapterSelectionFromModal('${escapeHtml(toolId)}')">${ICONS.save}<span>保存并探测</span></button>
        </div>
    </div>`;

    modal.classList.add("open");
    await previewSelectedAdapterInModal(toolAdapterId);
}

