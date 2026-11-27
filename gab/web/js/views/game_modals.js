// 游戏条目弹窗、图标预览、模拟器包名扫描与游戏快捷操作
import { appState, uiState, setCollapsibleState } from '../core/state.js';
import { apiCall, refreshState } from '../core/api.js';
import { escapeHtml, showToast, showConfirmDialog, openModal, closeModal } from '../core/utils.js';
import { getGabSelectVal, setGabSelectVal } from '../ui/select.js';
import { buildGameIconUrl, getGameFallbackIconHtml } from './tools_cockpit.js';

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
    const procListEl = document.getElementById("modalGameProcList");
    if (procListEl) { procListEl.style.display = "none"; procListEl.innerHTML = ""; }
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
    const procListEl = document.getElementById("modalGameProcList");
    if (procListEl) { procListEl.style.display = "none"; procListEl.innerHTML = ""; }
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

export async function probeGameProcessesForModal() {
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const execPath = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    const listBox = document.getElementById("modalGameProcList");
    const btn = document.getElementById("btnProbeGameProcs");

    if (btn) { btn.disabled = true; btn.textContent = "探测中..."; }
    try {
        const qs = new URLSearchParams({
            platform,
            exec_path: execPath,
            emu_dir: emuDir,
        });
        const res = await apiCall(`/api/games/probe-processes?${qs.toString()}`, "GET");
        if (!res.success) {
            showToast(res.error || "探测进程失败", "#ef4444");
            if (listBox) listBox.style.display = "none";
            return;
        }
        const candidates = res.candidates || [];
        if (!listBox) return;

        if (candidates.length === 0) {
            listBox.innerHTML = `<div class="emu-pkg-empty">未检测到候选进程，请先启动游戏/模拟器或填写路径后再试</div>`;
            listBox.style.display = "block";
            return;
        }

        const currentSet = new Set(
            (document.getElementById("modalGameProcesses")?.value || "")
                .split(/[,，\s]+/)
                .map(s => s.trim().toLowerCase())
                .filter(Boolean)
        );
        const headerHint = res.driver ? `驱动: ${escapeHtml(res.driver)}` : "点击可添加或移除";

        listBox.innerHTML = `
            <div class="emu-pkg-header">
                <span>候选宿主机进程 (${headerHint})</span>
                <button type="button" class="emu-pkg-close" onclick="document.getElementById('modalGameProcList').style.display='none'">收起</button>
            </div>
            <div class="emu-pkg-list">
                ${candidates.map(c => {
                    const checked = currentSet.has((c.name || "").toLowerCase());
                    const badge = c.running
                        ? `<span class="emu-pkg-fg-badge"><span class="emu-pkg-fg-dot"></span>运行中 ${c.memory_mb || 0}MB</span>`
                        : `<span class="emu-pkg-action">${checked ? "已选" : escapeHtml(c.label || "添加")}</span>`;
                    return `<button type="button" class="emu-pkg-item" onclick="toggleProbedGameProcess('${encodeURIComponent(c.name || '')}')">
                        <span class="emu-pkg-name">${escapeHtml(c.name)} · ${escapeHtml(c.label || "")}</span>
                        ${badge}
                    </button>`;
                }).join("")}
            </div>
        `;
        listBox.style.display = "block";
    } catch (e) {
        showToast("探测进程异常: " + e.message, "#ef4444");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "探测进程"; }
    }
}

export function toggleProbedGameProcess(rawName) {
    let procName = rawName || "";
    try { procName = decodeURIComponent(procName); } catch {}
    procName = procName.trim();
    if (!procName) return;

    const input = document.getElementById("modalGameProcesses");
    if (!input) return;
    const existing = input.value.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    const idx = existing.findIndex(x => x.toLowerCase() === procName.toLowerCase());
    if (idx >= 0) {
        existing.splice(idx, 1);
        showToast(`已移除进程: ${procName}`, "#f59e0b");
    } else {
        existing.push(procName);
        showToast(`已添加进程: ${procName}`, "#10b981");
    }
    input.value = existing.join(", ");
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
        policy_custom_config: policy_custom_config,
        ...(existingGame?.window_control ? { window_control: existingGame.window_control } : {}),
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

