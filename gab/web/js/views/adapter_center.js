// 适配器中心弹窗（列表、草稿预填、YAML 编辑、本地目录探测实测）
import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, openModal, closeModal } from "../core/utils.js";
import { renderAdapterContractHtml } from "../ui/adapter_contract.js";
import { animateTabEnter } from "../ui/motion.js";
import { renderToolsGrid } from "./game_workspace.js";

export async function openAdapterCenterModal(preferredId = null) {
    if (preferredId) uiState.activeAdapterId = preferredId;
    openModal("adapterCenterModal");
    await loadAdaptersList();
}

function _isViewingUnsavedDraft(adapterId = uiState.activeAdapterId) {
    return Boolean(uiState.draftAdapter && adapterId === uiState.draftAdapter.adapter_id);
}

function _syncDraftTextareaIfActive() {
    if (_isViewingUnsavedDraft()) {
        const txt = document.getElementById("adapterYamlTextarea");
        if (txt) {
            uiState.draftAdapter.raw_yaml = txt.value;
        }
    }
}

export function onAdapterYamlInput() {
    _syncDraftTextareaIfActive();
}

function _renderDraftBanner(draft) {
    const banner = document.getElementById("adapterDraftBanner");
    if (!banner) return;
    if (!draft) {
        banner.classList.add("u-hidden");
        banner.innerHTML = "";
        return;
    }

    const summary = draft.probe_summary || {};
    const todoText = (summary.manual_todo || []).join(" · ");
    const metaParts = [];
    if (summary.probed) {
        metaParts.push(`模式: ${summary.execution_mode || "cli"}`);
        if (summary.flags_count > 0) metaParts.push(`提取参数: ${summary.flags_count} 项`);
        if (summary.github_repo) metaParts.push(`仓库: ${summary.github_repo}`);
        if (summary.current_version && summary.current_version !== "未知") {
            metaParts.push(`版本: ${summary.current_version}`);
        }
    }

    banner.innerHTML = `
        <div class="adapter-draft-banner-main">
            <span class="tag tag-warn">未保存草稿</span>
            <span>${summary.probed ? "已根据本地目录探测预填 YAML，请校对" : "基于空白模板生成，请补充"} ${escapeHtml(todoText || "关键契约")} 后点击「保存 YAML 规则」。</span>
        </div>
        ${metaParts.length ? `<div class="adapter-draft-banner-meta">${escapeHtml(metaParts.join(" | "))}</div>` : ""}
    `;
    banner.classList.remove("u-hidden");
}

export async function loadAdaptersList() {
    try {
        const res = await apiCall("/api/adapters");
        uiState.currentAdapters = res.adapters || [];
        appState.adapters = uiState.currentAdapters;
        if (uiState.draftAdapter && uiState.currentAdapters.some(a => a.adapter_id === uiState.draftAdapter.adapter_id)) {
            uiState.draftAdapter = null;
        }
        const countSpan = document.getElementById("adapterCountSpan");
        if (countSpan) countSpan.textContent = uiState.currentAdapters.length;
        renderAdapterNavList();
        if (_isViewingUnsavedDraft()) {
            await selectAdapter(uiState.draftAdapter.adapter_id);
        } else if (uiState.currentAdapters.length > 0) {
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
    const draft = uiState.draftAdapter;
    const draftHtml = draft ? `
        <div class="adapter-nav-item ${draft.adapter_id === uiState.activeAdapterId ? 'active' : ''}" onclick="selectAdapter('${escapeHtml(draft.adapter_id)}')">
            <div class="adapter-nav-title">
                <span class="truncate-160">${escapeHtml(draft.name || draft.adapter_id)}</span>
                <span class="tag tag-xs tag-warn">草稿</span>
            </div>
            <div class="adapter-nav-sub">
                <span>ID: ${escapeHtml(draft.adapter_id)}</span> · <span>未保存</span>
            </div>
        </div>
    ` : "";

    if (uiState.currentAdapters.length === 0 && !draft) {
        container.innerHTML = `<div class="adapter-empty-box">暂无已注册适配器</div>`;
        return;
    }
    container.innerHTML = draftHtml + uiState.currentAdapters.map(ad => `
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
    _syncDraftTextareaIfActive();
    uiState.activeAdapterId = adapterId;
    renderAdapterNavList();

    const btnDel = document.getElementById("btnDeleteAdapter");
    const btnDiscard = document.getElementById("btnDiscardAdapterDraft");
    const btnSave = document.getElementById("btnSaveAdapterYaml");
    const txtYaml = document.getElementById("adapterYamlTextarea");

    if (_isViewingUnsavedDraft(adapterId)) {
        const draft = uiState.draftAdapter;
        const ad = draft.adapter || { adapter_id: draft.adapter_id, name: draft.name, version: "1.0.0" };
        document.getElementById("adapterActiveTitle").textContent = ad.name || adapterId;
        document.getElementById("adapterActiveTag").textContent = `${ad.adapter_id} · 未保存草稿`;
        document.getElementById("adapterActiveDesc").textContent = ad.description || "预填草稿（尚未保存入库）";
        if (btnDel) btnDel.style.display = "none";
        if (btnDiscard) btnDiscard.classList.remove("u-hidden");
        if (btnSave) btnSave.style.display = "inline-flex";
        if (txtYaml) {
            txtYaml.value = draft.raw_yaml || "";
            txtYaml.readOnly = false;
        }
        const testDirInput = document.getElementById("adapterTestDirInput");
        if (testDirInput && draft.root_dir && !testDirInput.value.trim()) {
            testDirInput.value = draft.root_dir;
        }
        _renderDraftBanner(draft);
        renderAdapterVisualPreview(ad);
        return;
    }

    _renderDraftBanner(null);
    if (btnDiscard) btnDiscard.classList.add("u-hidden");

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId)}`);
        const ad = res.adapter;
        if (!ad) return;

        document.getElementById("adapterActiveTitle").textContent = ad.name || adapterId;
        document.getElementById("adapterActiveTag").textContent = `${ad.adapter_id} · v${ad.version || '1.0.0'}`;
        document.getElementById("adapterActiveDesc").textContent = ad.description || "无详细描述";

        const isBuiltin = adapterId === "generic" || Boolean(ad.is_builtin);
        if (btnDel) {
            btnDel.style.display = isBuiltin ? "none" : "inline-flex";
        }
        if (btnSave) {
            btnSave.style.display = isBuiltin ? "none" : "inline-flex";
        }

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
        const wasDraft = _isViewingUnsavedDraft(savedAdapterId);
        const res = await apiCall(`/api/adapters/${encodeURIComponent(savedAdapterId)}`, "POST", { raw_yaml: rawYaml });
        if (wasDraft) {
            uiState.draftAdapter = null;
        }
        showToast(res.message || "已保存适配器规范", "#10b981");
        await loadAdaptersList();
        await selectAdapter(savedAdapterId);
        await refreshState();
        renderToolsGrid();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export function promptCreateAdapter() {
    const idEl = document.getElementById("createAdapterIdInput");
    const nameEl = document.getElementById("createAdapterNameInput");
    const descEl = document.getElementById("createAdapterDescInput");
    const dirEl = document.getElementById("createAdapterRefDirInput");
    if (idEl) idEl.value = "";
    if (nameEl) nameEl.value = "";
    if (descEl) descEl.value = "";
    if (dirEl) dirEl.value = "";
    openModal("createAdapterModal");
    setTimeout(() => idEl?.focus(), 40);
}

export async function submitCreateAdapterDraft() {
    const adapterId = document.getElementById("createAdapterIdInput")?.value?.trim() || "";
    const name = document.getElementById("createAdapterNameInput")?.value?.trim() || "";
    const description = document.getElementById("createAdapterDescInput")?.value?.trim() || "";
    const rootDir = document.getElementById("createAdapterRefDirInput")?.value?.trim() || "";

    if (!adapterId) {
        showToast("请输入适配器英文 ID", "#ef4444");
        document.getElementById("createAdapterIdInput")?.focus();
        return;
    }

    const submitBtn = document.getElementById("btnSubmitCreateAdapterDraft");
    const origText = submitBtn?.textContent || "生成草稿进入编辑器";
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = rootDir ? "正在探测生成草稿..." : "正在生成草稿...";
    }

    try {
        const res = await apiCall("/api/adapters/draft", "POST", {
            adapter_id: adapterId,
            name,
            description,
            root_dir: rootDir,
        });
        uiState.draftAdapter = {
            adapter_id: res.adapter_id,
            name: res.adapter?.name || name || res.adapter_id,
            raw_yaml: res.raw_yaml || "",
            adapter: res.adapter || null,
            probe_summary: res.probe_summary || null,
            root_dir: res.probe_summary?.root_dir || rootDir,
        };
        uiState.activeAdapterId = res.adapter_id;
        closeModal("createAdapterModal");

        const testDirEl = document.getElementById("adapterTestDirInput");
        if (testDirEl && uiState.draftAdapter.root_dir) {
            testDirEl.value = uiState.draftAdapter.root_dir;
        }

        renderAdapterNavList();
        await selectAdapter(res.adapter_id);
        switchAdapterTab("editor");
        showToast(
            res.probe_summary?.probed
                ? "已根据本地目录探测生成 YAML 草稿，请核对特征与关键词后保存"
                : "已生成空白模板草稿，请补充完善后保存",
            "#10b981"
        );
    } catch (e) {
        showToast("生成适配器草稿失败: " + e.message, "#ef4444");
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = origText;
        }
    }
}

export async function discardAdapterDraft() {
    if (!uiState.draftAdapter) return;
    uiState.draftAdapter = null;
    _renderDraftBanner(null);
    const nextId = uiState.currentAdapters.length > 0 ? uiState.currentAdapters[0].adapter_id : null;
    uiState.activeAdapterId = nextId;
    renderAdapterNavList();
    if (nextId) {
        await selectAdapter(nextId);
    }
    showToast("已丢弃未保存的适配器草稿", "#94a3b8");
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

    const isDraft = _isViewingUnsavedDraft();
    const curItem = uiState.currentAdapters.find(a => a.adapter_id === uiState.activeAdapterId);
    const isBuiltin = uiState.activeAdapterId === "generic" || Boolean(curItem?.is_builtin);
    const editorYaml = (!isBuiltin || isDraft) ? (document.getElementById("adapterYamlTextarea")?.value || "") : "";
    const payload = editorYaml.trim() ? { root_dir: dir, raw_yaml: editorYaml } : { root_dir: dir };

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(uiState.activeAdapterId)}/test`, "POST", payload);
        if (res.success === false) {
            title.textContent = "测试校验失败: " + (res.error || "未知错误");
            title.style.color = "#ef4444";
            return;
        }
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
