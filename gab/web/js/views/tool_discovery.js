// 本地 tools/ 目录发现横幅、扫描与批量确认导入弹窗
import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, openModal, closeModal, getExecutionModeMeta } from "../core/utils.js";
import { renderGabSelectHtml } from "../ui/select.js";

const DISMISS_STORAGE_KEY = "gab_dismissed_local_tools_sig";

function _getDiscoveryState() {
    if (!uiState.localToolsDiscovery) {
        uiState.localToolsDiscovery = {
            toolsDir: "",
            totalCount: 0,
            managedCount: 0,
            unmanagedCount: 0,
            unmanagedFolders: [],
            scanItems: [],
            drafts: {},
            showManaged: false,
            loading: false,
            importing: false,
        };
    }
    return uiState.localToolsDiscovery;
}

function _buildUnmanagedSignature(folders) {
    return (folders || []).slice().sort((a, b) => a.localeCompare(b)).join("|");
}

function _syncDiscoveryChrome() {
    const st = _getDiscoveryState();
    const count = Number(st.unmanagedCount || 0);
    const folders = st.unmanagedFolders || [];

    const btnBadge = document.getElementById("localToolsDiscoveryBtnBadge");
    if (btnBadge) {
        if (count > 0) {
            btnBadge.textContent = String(count);
            btnBadge.classList.remove("u-hidden");
        } else {
            btnBadge.textContent = "0";
            btnBadge.classList.add("u-hidden");
        }
    }

    const navDot = document.getElementById("navToolsDiscoveryDot");
    if (navDot) {
        navDot.classList.toggle("u-hidden", count <= 0);
    }

    const banner = document.getElementById("localToolsDiscoveryBanner");
    const bannerText = document.getElementById("localToolsDiscoveryBannerText");
    if (banner && bannerText) {
        const sig = _buildUnmanagedSignature(folders);
        const dismissedSig = localStorage.getItem(DISMISS_STORAGE_KEY) || "";
        const shouldShow = count > 0 && sig !== dismissedSig;
        banner.classList.toggle("u-hidden", !shouldShow);
        if (shouldShow) {
            const preview = folders.slice(0, 3).join("、");
            const suffix = folders.length > 3 ? ` 等 ${folders.length} 个目录` : "";
            bannerText.textContent = `在 tools/ 目录发现 ${count} 个未纳入管理的脚本：${preview}${suffix}`;
        }
    }
}

export async function refreshLocalToolsDiscoverySummary({ silent = true } = {}) {
    try {
        const res = await apiCall("/api/tools/local-discovery/summary", "GET");
        const st = _getDiscoveryState();
        st.toolsDir = res.tools_dir || "";
        st.totalCount = Number(res.total_count || 0);
        st.managedCount = Number(res.managed_count || 0);
        st.unmanagedCount = Number(res.unmanaged_count || 0);
        st.unmanagedFolders = Array.isArray(res.unmanaged_folders) ? res.unmanaged_folders : [];
        _syncDiscoveryChrome();
        return res;
    } catch (e) {
        if (!silent) {
            showToast("检测本地 tools/ 目录失败: " + e.message, "#ef4444");
        }
        return null;
    }
}

export function dismissLocalToolsDiscoveryBanner() {
    const st = _getDiscoveryState();
    const sig = _buildUnmanagedSignature(st.unmanagedFolders);
    if (sig) {
        localStorage.setItem(DISMISS_STORAGE_KEY, sig);
    }
    _syncDiscoveryChrome();
}

export async function openLocalToolsFolder() {
    try {
        const res = await apiCall("/api/tools/local-discovery/open-dir", "POST");
        if (res?.tools_dir) {
            showToast("已打开本地 tools/ 目录", "#10b981");
        }
    } catch (e) {
        showToast("打开 tools/ 目录失败: " + e.message, "#ef4444");
    }
}

function _buildAdapterOptions() {
    const list = appState.adapters || [];
    const opts = [{ value: "__auto__", label: "自动识别最佳适配器" }];
    list.forEach(a => {
        opts.push({ value: a.adapter_id, label: `${a.name} (${a.adapter_id})` });
    });
    return opts;
}

function _buildGameOptions() {
    const games = appState.config?.games || [];
    const opts = [{ value: "", label: "未分类（稍后归属）" }];
    games.forEach(g => {
        opts.push({ value: g.id, label: g.name });
    });
    return opts;
}

function _ensureDraftsForItems(items) {
    const st = _getDiscoveryState();
    const nextDrafts = {};
    items.forEach(item => {
        const key = item.folder_name;
        const prev = st.drafts[key];
        nextDrafts[key] = {
            selected: prev ? prev.selected : !item.already_managed,
            name: prev ? prev.name : (item.suggested_name || item.folder_name),
            adapter_id: prev ? prev.adapter_id : (item.adapter_id || "generic"),
            game_id: prev ? prev.game_id : (item.suggested_game_id || ""),
        };
    });
    st.drafts = nextDrafts;
}

function _updateModalFooterState() {
    const st = _getDiscoveryState();
    const selectedCount = (st.scanItems || []).filter(item => st.drafts[item.folder_name]?.selected).length;
    const summaryEl = document.getElementById("localDiscoveryFooterSummary");
    const importBtn = document.getElementById("btnConfirmImportLocalTools");
    if (summaryEl) {
        summaryEl.textContent = selectedCount > 0
            ? `已勾选 ${selectedCount} 项 · 自动以便携相对路径保存`
            : "请勾选需要纳入管理的目录";
    }
    if (importBtn) {
        importBtn.disabled = st.importing || selectedCount === 0;
        importBtn.textContent = st.importing ? "正在导入..." : `确认导入选中项 (${selectedCount})`;
    }
}

async function _handleCandidateAdapterChange(folderName, newAdapterId) {
    const st = _getDiscoveryState();
    const draft = st.drafts[folderName];
    if (!draft) return;
    draft.adapter_id = newAdapterId;

    try {
        const res = await apiCall("/api/tools/local-discovery/inspect-candidate", "POST", {
            folder_name: folderName,
            adapter_id: newAdapterId === "__auto__" ? null : newAdapterId,
        });
        if (res?.item) {
            const idx = st.scanItems.findIndex(it => it.folder_name === folderName);
            if (idx >= 0) {
                st.scanItems[idx] = res.item;
                draft.adapter_id = res.item.adapter_id || "generic";
            }
            _renderDiscoveryModalBody();
        }
    } catch (e) {
        showToast("重新探测适配器失败: " + e.message, "#ef4444");
    }
}

function _renderDiscoveryModalBody() {
    const st = _getDiscoveryState();
    const pathEl = document.getElementById("localDiscoveryPathLabel");
    const statsEl = document.getElementById("localDiscoveryStatsText");
    const listEl = document.getElementById("localDiscoveryList");
    const showManagedEl = document.getElementById("chkLocalDiscoveryShowManaged");
    if (pathEl) pathEl.textContent = st.toolsDir || "tools/";
    if (showManagedEl) showManagedEl.checked = Boolean(st.showManaged);

    if (statsEl) {
        statsEl.textContent = `共 ${st.totalCount} 个子目录 · 待纳入 ${st.unmanagedCount} · 已纳管 ${st.managedCount}`;
    }

    if (!listEl) return;

    if (st.loading) {
        listEl.innerHTML = `<div class="discovery-empty-state">正在扫描 tools/ 目录并执行适配器探测...</div>`;
        _updateModalFooterState();
        return;
    }

    const items = st.scanItems || [];
    if (items.length === 0) {
        listEl.innerHTML = `
            <div class="discovery-empty-state">
                <div class="discovery-empty-title">tools/ 目录下暂无可纳管的脚本子目录</div>
                <div class="discovery-empty-desc">
                    请将第三方脚本项目作为独立文件夹放入 tools/ 目录（例如 tools/MaaFgo/、tools/BGI/），再点击右上角「重新扫描」。
                </div>
                <button type="button" class="btn btn-sm" onclick="openLocalToolsFolder()">打开本地 tools/ 目录</button>
            </div>`;
        _updateModalFooterState();
        return;
    }

    const visibleItems = st.showManaged ? items : items.filter(it => !it.already_managed);
    if (visibleItems.length === 0) {
        listEl.innerHTML = `
            <div class="discovery-empty-state">
                <div class="discovery-empty-title">所有本地脚本目录均已纳入管理</div>
                <div class="discovery-empty-desc">
                    如需为已纳管目录派生多张流程卡片，可勾选上方「显示已纳管目录」。
                </div>
            </div>`;
        _updateModalFooterState();
        return;
    }

    const adapterOpts = _buildAdapterOptions();
    const gameOpts = _buildGameOptions();

    listEl.innerHTML = visibleItems.map(item => {
        const idx = items.indexOf(item);
        const draft = st.drafts[item.folder_name] || {
            selected: !item.already_managed,
            name: item.suggested_name || item.folder_name,
            adapter_id: item.adapter_id || "generic",
            game_id: item.suggested_game_id || "",
        };
        const modeMeta = getExecutionModeMeta(item.execution_mode || "cli");
        const entrySummaryParts = [];
        if (item.cli_exec_path) entrySummaryParts.push(`CLI: ${item.cli_exec_path}`);
        if (item.gui_exec_path && item.gui_exec_path !== item.cli_exec_path) {
            entrySummaryParts.push(`GUI: ${item.gui_exec_path}`);
        }
        if (item.web_ui_url) entrySummaryParts.push(`Web: ${item.web_ui_url}`);
        const entrySummary = entrySummaryParts.length > 0
            ? entrySummaryParts.join(" · ")
            : "未自动检测到可执行入口（导入后可在卡片中手动指定）";

        const adapterSelectId = `localDiscAdapter_${idx}`;
        const gameSelectId = `localDiscGame_${idx}`;
        const adapterSelectHtml = renderGabSelectHtml(
            adapterSelectId,
            adapterOpts,
            draft.adapter_id,
            (val) => _handleCandidateAdapterChange(item.folder_name, val),
            "compact u-w-full"
        );
        const gameSelectHtml = renderGabSelectHtml(
            gameSelectId,
            gameOpts,
            draft.game_id,
            (val) => {
                if (st.drafts[item.folder_name]) {
                    st.drafts[item.folder_name].game_id = val;
                }
            },
            "compact u-w-full"
        );

        const managedBadge = item.already_managed
            ? `<span class="discovery-tag discovery-tag-muted">已纳管 · ${(item.managed_tools || []).length} 卡</span>`
            : `<span class="discovery-tag discovery-tag-new">待纳入</span>`;

        const verTag = item.current_version && item.current_version !== "未知"
            ? `<span class="discovery-tag font-mono">${escapeHtml(item.current_version)}</span>`
            : "";

        const warnTag = !item.has_detected_entry
            ? `<span class="discovery-tag discovery-tag-warn">未识别入口</span>`
            : "";

        return `
        <div class="discovery-item-row ${draft.selected ? "is-selected" : ""}">
            <div class="discovery-item-header">
                <label class="discovery-item-title-check">
                    <input type="checkbox" ${draft.selected ? "checked" : ""} onchange="toggleLocalDiscoveryItem(${idx}, this.checked)">
                    <span class="discovery-folder-path font-mono">${escapeHtml(item.portable_root_dir || `tools/${item.folder_name}`)}</span>
                </label>
                <div class="discovery-item-tags">
                    ${managedBadge}
                    <span class="discovery-tag">${escapeHtml(modeMeta.shortLabel)}</span>
                    ${verTag}
                    ${warnTag}
                </div>
            </div>
            <div class="discovery-item-fields">
                <div class="discovery-field">
                    <span class="discovery-field-label">卡片名称</span>
                    <input type="text" class="input input-sm" value="${escapeHtml(draft.name)}" oninput="onLocalDiscoveryNameInput(${idx}, this.value)" placeholder="输入脚本卡片名称">
                </div>
                <div class="discovery-field">
                    <span class="discovery-field-label">匹配适配器</span>
                    ${adapterSelectHtml}
                </div>
                <div class="discovery-field">
                    <span class="discovery-field-label">归属游戏</span>
                    ${gameSelectHtml}
                </div>
            </div>
            <div class="discovery-item-meta font-mono" title="${escapeHtml(entrySummary)}">${escapeHtml(entrySummary)}</div>
        </div>`;
    }).join("");

    _updateModalFooterState();
}

export async function rescanLocalToolsDirectory() {
    const st = _getDiscoveryState();
    st.loading = true;
    _renderDiscoveryModalBody();

    try {
        const res = await apiCall("/api/tools/local-discovery/scan", "GET");
        st.toolsDir = res.tools_dir || "";
        st.totalCount = Number(res.total_count || 0);
        st.managedCount = Number(res.managed_count || 0);
        st.unmanagedCount = Number(res.unmanaged_count || 0);
        st.scanItems = Array.isArray(res.items) ? res.items : [];
        st.unmanagedFolders = st.scanItems.filter(it => !it.already_managed).map(it => it.folder_name);
        if (st.unmanagedCount === 0 && st.managedCount > 0) {
            st.showManaged = true;
        }
        _ensureDraftsForItems(st.scanItems);
        _syncDiscoveryChrome();
    } catch (e) {
        showToast("扫描本地 tools/ 目录失败: " + e.message, "#ef4444");
    } finally {
        st.loading = false;
        _renderDiscoveryModalBody();
    }
}

export async function openLocalToolsDiscoveryModal() {
    const st = _getDiscoveryState();
    st.drafts = {};
    st.showManaged = false;
    openModal("toolsDiscoveryModal");
    await rescanLocalToolsDirectory();
}

export function toggleLocalDiscoveryItem(index, checked) {
    const st = _getDiscoveryState();
    const item = (st.scanItems || [])[index];
    if (!item || !st.drafts[item.folder_name]) return;
    st.drafts[item.folder_name].selected = Boolean(checked);
    _renderDiscoveryModalBody();
}

export function onLocalDiscoveryNameInput(index, value) {
    const st = _getDiscoveryState();
    const item = (st.scanItems || [])[index];
    if (!item || !st.drafts[item.folder_name]) return;
    st.drafts[item.folder_name].name = value;
}

export function toggleLocalDiscoverySelectAll(selectAll) {
    const st = _getDiscoveryState();
    (st.scanItems || []).forEach(item => {
        if (!st.showManaged && item.already_managed) return;
        if (st.drafts[item.folder_name]) {
            st.drafts[item.folder_name].selected = Boolean(selectAll);
        }
    });
    _renderDiscoveryModalBody();
}

export function toggleLocalDiscoveryShowManaged(checked) {
    const st = _getDiscoveryState();
    st.showManaged = Boolean(checked);
    _renderDiscoveryModalBody();
}

export async function confirmImportLocalTools() {
    const st = _getDiscoveryState();
    if (st.importing) return;

    const payloadItems = (st.scanItems || [])
        .filter(item => st.drafts[item.folder_name]?.selected)
        .map(item => {
            const draft = st.drafts[item.folder_name];
            return {
                folder_name: item.folder_name,
                name: (draft.name || "").trim() || item.suggested_name || item.folder_name,
                adapter_id: draft.adapter_id || item.adapter_id || "generic",
                game_id: draft.game_id || "",
            };
        });

    if (payloadItems.length === 0) {
        showToast("请至少勾选一个脚本目录", "#f59e0b");
        return;
    }

    st.importing = true;
    _updateModalFooterState();
    try {
        const res = await apiCall("/api/tools/local-discovery/import", "POST", { items: payloadItems });
        const importedCount = Number(res.imported_count || 0);
        const errCount = Array.isArray(res.errors) ? res.errors.length : 0;

        if (res.summary) {
            st.toolsDir = res.summary.tools_dir || st.toolsDir;
            st.totalCount = Number(res.summary.total_count || 0);
            st.managedCount = Number(res.summary.managed_count || 0);
            st.unmanagedCount = Number(res.summary.unmanaged_count || 0);
            st.unmanagedFolders = Array.isArray(res.summary.unmanaged_folders) ? res.summary.unmanaged_folders : [];
        }
        _syncDiscoveryChrome();

        if (importedCount > 0) {
            const firstImported = (res.imported || [])[0];
            if (firstImported) {
                uiState.currentActiveGameId = firstImported.game_id || "uncategorized";
                localStorage.setItem("gab_active_game_id", uiState.currentActiveGameId);
            }
            const errHint = errCount > 0 ? `（${errCount} 项失败）` : "";
            showToast(`已成功导入 ${importedCount} 个本地脚本${errHint}`, errCount > 0 ? "#f59e0b" : "#10b981");
            closeModal("toolsDiscoveryModal");
            await refreshState();
            await refreshLocalToolsDiscoverySummary({ silent: true });
        } else {
            const firstErr = res.errors?.[0]?.error || "未知错误";
            showToast("导入失败: " + firstErr, "#ef4444");
        }
    } catch (e) {
        showToast("批量导入失败: " + e.message, "#ef4444");
    } finally {
        st.importing = false;
        _updateModalFooterState();
    }
}
