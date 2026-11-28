// 适配器中心弹窗（列表、YAML 编辑、本地目录探测实测）
import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, openModal } from "../core/utils.js";
import { renderAdapterContractHtml } from "../ui/adapter_contract.js";
import { animateTabEnter } from "../ui/motion.js";
import { renderToolsGrid } from "./game_workspace.js";

export async function openAdapterCenterModal(preferredId = null) {
    if (preferredId) uiState.activeAdapterId = preferredId;
    openModal("adapterCenterModal");
    await loadAdaptersList();
}

export async function loadAdaptersList() {
    try {
        const res = await apiCall("/api/adapters");
        uiState.currentAdapters = res.adapters || [];
        appState.adapters = uiState.currentAdapters;
        const countSpan = document.getElementById("adapterCountSpan");
        if (countSpan) countSpan.textContent = uiState.currentAdapters.length;
        renderAdapterNavList();
        if (uiState.currentAdapters.length > 0) {
            const targetId = uiState.activeAdapterId && uiState.currentAdapters.some(a => a.adapter_id === uiState.activeAdapterId)
                ? uiState.activeAdapterId
                : uiState.currentAdapters[0].adapter_id;
            await selectAdapter(targetId);
        }
    } catch (e) {
        showToast("加载适配器列表失败: " + e.message, "#ef4444");
    }
}

export function renderAdapterNavList() {
    const container = document.getElementById("adapterNavList");
    if (!container) return;
    if (uiState.currentAdapters.length === 0) {
        container.innerHTML = `<div class="adapter-empty-box">暂无已注册适配器</div>`;
        return;
    }
    container.innerHTML = uiState.currentAdapters.map(ad => `
        <div class="adapter-nav-item ${ad.adapter_id === uiState.activeAdapterId ? 'active' : ''}" onclick="selectAdapter('${escapeHtml(ad.adapter_id)}')">
            <div class="adapter-nav-title">
                <span class="truncate-160">${escapeHtml(ad.name)}</span>
                <span class="tag tag-xs">${ad.is_builtin ? '内置基准' : 'YAML扩展'}</span>
            </div>
            <div class="adapter-nav-sub">
                <span>ID: ${escapeHtml(ad.adapter_id)}</span> · <span>v${escapeHtml(ad.version)}</span>
            </div>
        </div>
    `).join("");
}

export async function selectAdapter(adapterId) {
    uiState.activeAdapterId = adapterId;
    renderAdapterNavList();

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId)}`);
        const ad = res.adapter;
        if (!ad) return;

        document.getElementById("adapterActiveTitle").textContent = ad.name || adapterId;
        document.getElementById("adapterActiveTag").textContent = `${ad.adapter_id} · v${ad.version || '1.0.0'}`;
        document.getElementById("adapterActiveDesc").textContent = ad.description || "无详细描述";

        const isBuiltin = adapterId === "generic" || Boolean(ad.is_builtin);
        const btnDel = document.getElementById("btnDeleteAdapter");
        if (btnDel) {
            btnDel.style.display = isBuiltin ? "none" : "inline-flex";
        }
        const btnSave = document.getElementById("btnSaveAdapterYaml");
        if (btnSave) {
            btnSave.style.display = isBuiltin ? "none" : "inline-flex";
        }

        const txtYaml = document.getElementById("adapterYamlTextarea");
        if (txtYaml) {
            txtYaml.value = ad._raw_yaml || "";
            txtYaml.readOnly = isBuiltin;
        }

        renderAdapterVisualPreview(ad);
    } catch (e) {
        showToast("读取适配器详情失败: " + e.message, "#ef4444");
    }
}

export function switchAdapterTab(tabName) {
    const changed = uiState.currentAdapterTab !== tabName;
    uiState.currentAdapterTab = tabName;
    document.querySelectorAll(".adapter-tab-item").forEach(el => {
        el.classList.toggle("active", el.id === `atab_${tabName}`);
    });
    document.getElementById("apane_preview").style.display = tabName === "preview" ? "flex" : "none";
    document.getElementById("apane_editor").style.display = tabName === "editor" ? "flex" : "none";
    document.getElementById("apane_test").style.display = tabName === "test" ? "flex" : "none";
    if (changed) {
        animateTabEnter(document.getElementById(`apane_${tabName}`));
    }
}

export function renderAdapterVisualPreview(ad) {
    const container = document.getElementById("adapterVisualContent");
    if (!container) return;
    container.innerHTML = renderAdapterContractHtml(ad, { showHeader: false, compact: false });
}

export async function saveActiveAdapterYaml() {
    if (!uiState.activeAdapterId) return;
    const rawYaml = document.getElementById("adapterYamlTextarea")?.value;
    if (!rawYaml) {
        showToast("YAML 规则内容不可为空", "#ef4444");
        return;
    }

    try {
        const savedAdapterId = uiState.activeAdapterId;
        const res = await apiCall(`/api/adapters/${encodeURIComponent(savedAdapterId)}`, "POST", { raw_yaml: rawYaml });
        showToast(res.message || "已保存适配器规范", "#10b981");
        await loadAdaptersList();
        await selectAdapter(savedAdapterId);
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function promptCreateAdapter() {
    const aid = prompt("请输入新建适配器的英文ID (例如 my_game_script):", "");
    if (!aid || !aid.trim()) return;
    const name = prompt("请输入适配器显示名称:", aid.trim());
    if (!name || !name.trim()) return;
    const desc = prompt("请输入适配器用途简述 (选填):", "") || "";

    try {
        const res = await apiCall("/api/adapters/create", "POST", {
            adapter_id: aid.trim(),
            name: name.trim(),
            description: desc.trim()
        });
        showToast(res.message || "创建成功", "#10b981");
        await loadAdaptersList();
        await selectAdapter(res.adapter_id || aid.trim());
        switchAdapterTab("editor");
        renderToolsGrid();
    } catch (e) {
        showToast("新建适配器失败: " + e.message, "#ef4444");
    }
}

export async function deleteActiveAdapter() {
    if (!uiState.activeAdapterId || uiState.activeAdapterId === "generic") return;
    const ok = await showConfirmDialog({
        title: "删除适配器",
        message: `确定要删除适配器 [${uiState.activeAdapterId}] 吗？此操作将移除其 YAML 规则文件。`,
        confirmText: "删除",
        isDanger: true
    });
    if (ok) {
        try {
            await apiCall(`/api/adapters/${encodeURIComponent(uiState.activeAdapterId)}`, "DELETE");
            showToast("已删除适配器", "#ef4444");
            uiState.activeAdapterId = null;
            await loadAdaptersList();
            await refreshState();
        } catch (e) {
            showToast("删除失败: " + e.message, "#ef4444");
        }
    }
}

export async function runAdapterDirectoryTest() {
    if (!uiState.activeAdapterId) return;
    const dir = document.getElementById("adapterTestDirInput")?.value?.trim();
    if (!dir) {
        showToast("请输入待测试的本地目录路径", "#ef4444");
        return;
    }

    const box = document.getElementById("adapterTestResultBox");
    const title = document.getElementById("adapterTestStatusTitle");
    const details = document.getElementById("adapterTestDetails");
    box.style.display = "block";
    title.textContent = "正在探测本地目录...";
    title.style.color = "#3b82f6";
    details.innerHTML = "";

    try {
        const res = await apiCall(`/api/adapters/${uiState.activeAdapterId}/test`, "POST", { root_dir: dir });
        if (res.matched) {
            title.textContent = "✓ 探测成功：该目录符合本适配器规范！";
            title.style.color = "#10b981";
        } else {
            title.textContent = "✗ 未能完全匹配：部分特征文件或可执行程序缺失";
            title.style.color = "#f59e0b";
        }

        details.innerHTML = `
            <div><strong>测试路径：</strong> <code>${escapeHtml(res.root_dir)}</code></div>
            <div><strong>诊断总结：</strong> ${escapeHtml(res.diagnostics || '')}</div>
            <div class="u-mt-15"><strong>命中特征文件 (${res.matched_signatures.length}/${res.total_signatures.length})：</strong> ${res.matched_signatures.map(s => `<span class="tag tag-active text-xs">${escapeHtml(s)}</span>`).join(" ") || '无'}</div>
            <div class="u-mt-15"><strong>发现的 CLI 程序：</strong> ${res.found_cli_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
            <div class="u-mt-1"><strong>发现的 GUI 程序：</strong> ${res.found_gui_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
        `;
    } catch (e) {
        title.textContent = "测试出错: " + e.message;
        title.style.color = "#ef4444";
    }
}
