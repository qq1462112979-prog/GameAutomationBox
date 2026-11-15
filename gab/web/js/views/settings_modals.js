import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, openModal, closeModal } from "../core/utils.js";
import { mountGabSelect, getGabSelectVal, setGabSelectVal } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";

export function applyGlobalSettingsToDOM() {
    const s = appState.config.settings || {};
    document.body.classList.toggle("density-compact", s.ui_density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${s.terminal_font_size || 13}px`);
    const autoScrollChk = document.getElementById("chkTerminalAutoScroll");
    if (autoScrollChk && s.auto_scroll_terminal !== undefined) {
        autoScrollChk.checked = Boolean(s.auto_scroll_terminal);
    }
}

export function previewUiCustomizations() {
    const density = getGabSelectVal("setUiDensity") || "standard";
    const fontSize = getGabSelectVal("setTerminalFontSize") || "13";
    document.body.classList.toggle("density-compact", density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${fontSize}px`);
}

export function openGlobalSettingsModal() {
    switchView("settings");
    refreshDisplayMetrics();
}

export async function refreshDisplayMetrics() {
    try {
        const m = await apiCall("/api/window/metrics");
        const el = document.getElementById("displayMetricsText");
        if (el) {
            el.textContent = `主屏物理: ${m.screen_w}×${m.screen_h} | 系统缩放: ${Math.round(m.scale * 100)}% (${m.dpi} DPI) | 逻辑工作区: ${m.logical_work_w}×${m.logical_work_h} 像素`;
        }
    } catch (e) {
        console.warn("读取显示器参数失败", e);
    }
}

export async function applyWindowSizeNow() {
    const w = parseInt(document.getElementById("setWinWidth")?.value || "1440", 10);
    const h = parseInt(document.getElementById("setWinHeight")?.value || "960", 10);
    try {
        const res = await apiCall("/api/window/resize", "POST", { width: w, height: h });
        showToast(`已调整桌面窗口尺寸: ${res.logical_size || (w + '×' + h)} (DPI: ${Math.round(res.scale * 100)}%)`, "#10b981");
        refreshDisplayMetrics();
    } catch (e) {
        showToast("调整窗口尺寸失败: " + e.message, "#ef4444");
    }
}

export async function minimizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().minimize();
            return;
        }
        await apiCall("/api/window/minimize", "POST");
    } catch (e) {
        showToast("最小化失败: " + e.message, "#ef4444");
    }
}

export async function toggleMaximizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().toggleMaximize();
            return;
        }
        await apiCall("/api/window/maximize", "POST");
    } catch (e) {
        showToast("窗口状态切换失败: " + e.message, "#ef4444");
    }
}

export async function closeDesktopWindow() {
    const choice = await showConfirmDialog({
        title: "关闭 GameAutomationBox",
        message: "后台服务当前以静默模式运行。您可以选择“仅关闭窗口”（后台继续驻留以支持定时任务与手机远程），或“彻底退出 GAB”。",
        cancelText: "取消",
        altText: "仅关闭窗口",
        confirmText: "彻底退出 GAB",
        isDanger: true
    });
    if (!choice) return;

    if (choice === "confirm") {
        try {
            await apiCall("/api/system/exit", "POST");
        } catch (e) {
            // 若后端已离线则直接关闭窗口
        }
    }

    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().close();
            return;
        }
        await apiCall("/api/window/close", "POST");
    } catch (e) {
        window.close();
    }
}

export function renderGlobalSettingsForm() {
    const s = appState.config.settings || {};
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.value = val;
    };
    const setChk = (id, val) => {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.checked = Boolean(val);
    };

    setVal("setWinWidth", s.window_width ?? 1920);
    setVal("setWinHeight", s.window_height ?? 1080);
    setGabSelectVal("setUiDensity", s.ui_density || "standard", true);
    setGabSelectVal("setTerminalFontSize", String(s.terminal_font_size || 13), true);
    setVal("setMaxLogLines", s.max_log_lines ?? 1500);
    setChk("setConfirmBeforeDelete", s.confirm_before_delete ?? true);

    setChk("setCheckUpdatesOnStartup", s.check_updates_on_startup ?? false);
    setChk("setAutoClearLogsOnRun", s.auto_clear_logs_on_run ?? false);
    setVal("setGithubProxyPrefix", s.github_proxy_prefix ?? "https://ghfast.top/");
    setVal("setHttpProxy", s.http_proxy ?? "");
}

export async function saveGlobalSettingsFromUI() {
    const s = appState.config?.settings || {};
    const payload = {
        ...s,
        window_width: parseInt(document.getElementById("setWinWidth")?.value || "1920", 10),
        window_height: parseInt(document.getElementById("setWinHeight")?.value || "1080", 10),
        ui_density: getGabSelectVal("setUiDensity") || "standard",
        terminal_font_size: parseInt(getGabSelectVal("setTerminalFontSize") || "13", 10),
        max_log_lines: parseInt(document.getElementById("setMaxLogLines")?.value || "1500", 10),
        confirm_before_delete: document.getElementById("setConfirmBeforeDelete") ? document.getElementById("setConfirmBeforeDelete").checked : true,
        auto_scroll_terminal: isAutoScrollEnabled(),

        check_updates_on_startup: document.getElementById("setCheckUpdatesOnStartup") ? document.getElementById("setCheckUpdatesOnStartup").checked : false,
        auto_clear_logs_on_run: document.getElementById("setAutoClearLogsOnRun") ? document.getElementById("setAutoClearLogsOnRun").checked : false,
        github_proxy_prefix: document.getElementById("setGithubProxyPrefix") ? document.getElementById("setGithubProxyPrefix").value.trim() : "https://ghfast.top/",
        http_proxy: document.getElementById("setHttpProxy") ? document.getElementById("setHttpProxy").value.trim() : "",
        queue_default_post_action: s.queue_default_post_action || "none"
    };

    try {
        await apiCall("/api/settings", "POST", payload);
        showToast("已保存全局设置", "#10b981");
        refreshState();
    } catch (e) {
        showToast("保存全局设置失败: " + e.message, "#ef4444");
    }
}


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
                ? activeAdapterId
                : uiState.currentAdapters[0].adapter_id;
            selectAdapter(targetId);
        }
    } catch (e) {
        showToast("加载适配器列表失败: " + e.message, "#ef4444");
    }
}

export function renderAdapterNavList() {
    const container = document.getElementById("adapterNavList");
    if (!container) return;
    if (uiState.currentAdapters.length === 0) {
        container.innerHTML = `<div style="text-align:center; padding:20px; font-size:12px; color:var(--text-muted);">暂无已注册适配器</div>`;
        return;
    }
    container.innerHTML = uiState.currentAdapters.map(ad => `
        <div class="adapter-nav-item ${ad.adapter_id === uiState.activeAdapterId ? 'active' : ''}" onclick="selectAdapter('${escapeHtml(ad.adapter_id)}')">
            <div class="adapter-nav-title">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:160px;">${escapeHtml(ad.name)}</span>
                <span class="tag" style="font-size:10px; padding:1px 5px;">${ad.is_builtin ? '内置基准' : 'YAML扩展'}</span>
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
    uiState.currentAdapterTab = tabName;
    document.querySelectorAll(".adapter-tab-item").forEach(el => {
        el.classList.toggle("active", el.id === `atab_${tabName}`);
    });
    document.getElementById("apane_preview").style.display = tabName === "preview" ? "flex" : "none";
    document.getElementById("apane_editor").style.display = tabName === "editor" ? "flex" : "none";
    document.getElementById("apane_test").style.display = tabName === "test" ? "flex" : "none";
}

export function renderAdapterVisualPreview(ad) {
    const container = document.getElementById("adapterVisualContent");
    if (!container) return;

    const det = ad.detection || {};
    const obs = ad.observation || {};
    const ver = ad.versioning || {};
    const wd = obs.default_watchdog || {};
    const flags = ad.cli_parameters?.flags || [];

    const sigs = (det.signature_files || []).map(s => `<code style="background:#070a10; padding:2px 6px; border:1px solid #1e293b; color:#38bdf8;">${escapeHtml(s)}</code>`).join(" ");
    const cliExes = (det.cli_candidates || []).join(", ") || "自动扫描 (.exe / .py / .bat / .cmd)";
    const guiExes = (det.gui_candidates || []).join(", ") || "可选";
    const killProcs = (ad.runtime?.associated_processes || []).map(p => `<span class="tag tag-danger" style="font-size:11px;">${escapeHtml(p)}</span>`).join(" ");
    const logCands = (obs.candidate_log_paths || []).map(p => `<code>${escapeHtml(p)}</code>`).join(" ");
    const doneKws = (obs.complete_keywords || []).map(k => `<span class="tag tag-active" style="font-size:11px;">${escapeHtml(k)}</span>`).join(" ");
    const blockedKws = (obs.blocked_keywords || []).map(k => `<span class="tag tag-danger" style="font-size:11px;">${escapeHtml(k)}</span>`).join(" ");

    const flagsHtml = flags.length === 0
        ? `<div style="color:var(--text-muted); font-size:12px;">未显式声明固定参数（运行时将自动通过 <code>--help</code> 动态探测程序参数）。</div>`
        : `<table class="table" style="font-size:12px; margin-top:6px;">
            <thead>
                <tr>
                    <th style="width:140px;">参数 Flag</th>
                    <th style="width:160px;">控件标签</th>
                    <th>说明</th>
                    <th style="width:80px;">默认值</th>
                </tr>
            </thead>
            <tbody>
                ${flags.map(f => `
                    <tr>
                        <td><code style="color:#10b981;">${escapeHtml(f.flag)} ${escapeHtml(f.alias || '')}</code></td>
                        <td><strong>${escapeHtml(f.label || '')}</strong></td>
                        <td style="color:var(--text-secondary);">${escapeHtml(f.description || '')}</td>
                        <td>${f.default ? '<span style="color:#10b981;">开</span>' : '<span style="color:#64748b;">关</span>'}</td>
                    </tr>
                `).join("")}
            </tbody>
        </table>`;

    container.innerHTML = `
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:14px; margin-bottom:14px;">
            <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
                <div style="font-size:11px; font-weight:700; color:#3b82f6; margin-bottom:6px;">[1] 识别与入口绑定 (Detection)</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>特征文件：</strong> ${sigs || '通用全目录扫描'}</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>CLI 入口候选：</strong> <code style="color:#10b981;">${escapeHtml(cliExes)}</code></div>
                <div style="font-size:12px;"><strong>GUI 入口候选：</strong> <code style="color:#94a3b8;">${escapeHtml(guiExes)}</code></div>
            </div>

            <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
                <div style="font-size:11px; font-weight:700; color:#10b981; margin-bottom:6px;">[2] 状态感知与看门狗契约 (Observation)</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>候选外部日志：</strong> ${logCands || '仅控制台管道'}</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>完成词：</strong> ${doneKws || '无'} · <strong>阻塞词：</strong> ${blockedKws || '无'}</div>
                <div style="font-size:12px; color:var(--text-secondary);">
                    超时: ${wd.max_duration_minutes || 45}m · 静默: ${wd.log_idle_minutes || 10}m · 关联进程: ${killProcs || '无'}
                </div>
            </div>
        </div>

        <div style="background:#141b2c; border:1px solid #1e293b; padding:12px; margin-bottom:14px;">
            <div style="font-size:11px; font-weight:700; color:#10b981; margin-bottom:4px;">[3] 启动契约与 CLI 参数映射表 (支持 --help 补充探测)</div>
            ${flagsHtml}
        </div>

        <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
            <div style="font-size:11px; font-weight:700; color:#94a3b8; margin-bottom:4px;">[4] 版本与配置契约 (Versioning & Schema)</div>
            <div style="font-size:12px; color:var(--text-secondary);">
                版本探测序: <code>${escapeHtml((ver.probe_order || []).join(" → ") || "git_head")}</code> ·
                更新方式: <code>${escapeHtml(ver.update_method || "github_release")}</code> ·
                结构化配置槽位: ${ad.config_schema?.supports_schema_edit ? "已启用" : "未声明 (纯命令行契约)"}
            </div>
        </div>
    `;
}

export async function saveActiveAdapterYaml() {
    if (!uiState.activeAdapterId) return;
    const rawYaml = document.getElementById("adapterYamlTextarea")?.value;
    if (!rawYaml) {
        showToast("YAML 规则内容不可为空", "#ef4444");
        return;
    }

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(uiState.activeAdapterId)}`, "POST", { raw_yaml: rawYaml });
        showToast(res.message || "已保存适配器规范", "#10b981");
        await loadAdaptersList();
        await selectAdapter(uiState.activeAdapterId);
        renderToolsGrid();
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
            renderToolsGrid();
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
            <div style="margin-top:6px;"><strong>命中特征文件 (${res.matched_signatures.length}/${res.total_signatures.length})：</strong> ${res.matched_signatures.map(s => `<span class="tag tag-success" style="font-size:11px;">${escapeHtml(s)}</span>`).join(" ") || '无'}</div>
            <div style="margin-top:6px;"><strong>发现的 CLI 程序：</strong> ${res.found_cli_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
            <div style="margin-top:4px;"><strong>发现的 GUI 程序：</strong> ${res.found_gui_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
        `;
    } catch (e) {
        title.textContent = "测试出错: " + e.message;
        title.style.color = "#ef4444";
    }
}

/* ==============================================================================
   安卓移动入口与远程控制管理 (Mobile PWA + LAN/Remote + QR)
   ============================================================================== */

export async function openRemotePortalModal() {
    openModal("remotePortalModal");
    await loadRemotePortalInfo();
}

export async function loadRemotePortalInfo() {
    try {
        const info = await apiCall("/api/remote/info");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
    } catch (e) {
        showToast("读取远程入口状态失败: " + e.message, "#ef4444");
    }
}

export function renderRemotePortalInfo(info) {
    if (!info) return;
    const badge = document.getElementById("remoteBindBadge");
    if (badge) {
        const isOpen = info.runtime_listen_host === "0.0.0.0";
        badge.className = isOpen ? "tag tag-active" : "tag";
        badge.textContent = isOpen
            ? `局域网/远程监听中 (0.0.0.0:${info.runtime_port})`
            : `仅本机监听 (127.0.0.1:${info.runtime_port})`;
    }

    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = info.needs_restart ? "flex" : "none";
    }

    const chkEnabled = document.getElementById("remEnabledChk");
    const chkPin = document.getElementById("remRequirePinChk");
    const pinInput = document.getElementById("remPinInput");
    const customInput = document.getElementById("remCustomUrlInput");
    if (chkEnabled) chkEnabled.checked = Boolean(info.enabled);
    if (chkPin) chkPin.checked = Boolean(info.require_pin);
    if (pinInput && info.is_local) pinInput.value = info.pin_code || "";
    if (customInput) customInput.value = info.custom_remote_url || "";

    const fwText = document.getElementById("remFirewallText");
    const fwBtn = document.getElementById("remFirewallBtn");
    if (fwText && info.firewall) {
        fwText.textContent = info.firewall.message || "-";
        fwText.style.color = info.firewall.allowed ? "#10b981" : "#f59e0b";
    }
    if (fwBtn && info.firewall) {
        fwBtn.textContent = info.firewall.allowed ? "重新放行" : "一键放行端口";
    }

    const endpoints = info.endpoints || [];
    const epOpts = endpoints.map(ep => ({
        value: ep.base_url,
        label: `${ep.label} (${ep.base_url})`
    }));
    const prevVal = getGabSelectVal("remoteEndpointSelect");
    const chosenVal = epOpts.some(o => o.value === prevVal)
        ? prevVal
        : (epOpts[0]?.value || `http://127.0.0.1:${info.runtime_port || 8765}`);

    mountGabSelect("remoteEndpointSelect", epOpts, chosenVal, () => refreshSelectedRemoteQr());
}

export function onRemoteFieldPreviewChange() {
    if (!uiState.currentRemoteInfo) return;
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const runtimeOpen = uiState.currentRemoteInfo.runtime_listen_host === "0.0.0.0";
    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = (enabled !== runtimeOpen) ? "flex" : "none";
    }
}

export async function refreshSelectedRemoteQr() {
    const baseUrl = getGabSelectVal("remoteEndpointSelect");
    const withPair = Boolean(document.getElementById("remWithPairChk")?.checked);
    const qrBox = document.getElementById("remoteQrBox");
    const urlText = document.getElementById("remoteQrUrlText");
    if (!baseUrl || !qrBox) return;

    try {
        const res = await apiCall("/api/remote/pairing-qr", "POST", {
            base_url: baseUrl,
            with_pairing_code: withPair
        });
        uiState.currentQrTargetUrl = res.url || "";
        qrBox.innerHTML = res.svg || "";
        if (urlText) {
            urlText.textContent = withPair
                ? `${uiState.currentQrTargetUrl}  (5分钟内免密有效)`
                : uiState.currentQrTargetUrl;
        }
    } catch (e) {
        qrBox.innerHTML = `<span style="font-size:12px; color:#ef4444; padding:12px; text-align:center;">${escapeHtml(e.message)}</span>`;
    }
}

export async function saveRemotePortalConfig(andRestart = false) {
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const requirePin = Boolean(document.getElementById("remRequirePinChk")?.checked);
    const pinCode = (document.getElementById("remPinInput")?.value || "").trim();
    const customUrl = (document.getElementById("remCustomUrlInput")?.value || "").trim();

    try {
        const info = await apiCall("/api/remote/config", "POST", {
            enabled,
            require_pin: requirePin,
            pin_code: pinCode,
            custom_remote_url: customUrl,
            token_ttl_hours: uiState.currentRemoteInfo?.token_ttl_hours || 168
        });
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
        refreshState();
        showToast("已保存安卓远程接入配置", "#10b981");

        if (andRestart) {
            await restartGabRemoteBinding();
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function regenerateRemotePinNow() {
    try {
        const info = await apiCall("/api/remote/generate-pin", "POST");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        showToast(`已生成新口令: ${info.pin_code}`, "#10b981");
    } catch (e) {
        showToast("生成口令失败: " + e.message, "#ef4444");
    }
}

export async function allowRemoteFirewallNow() {
    try {
        const res = await apiCall("/api/remote/firewall-allow", "POST");
        if (res.success) {
            showToast(res.message || "已放行防火墙端口", "#10b981");
            await loadRemotePortalInfo();
        } else {
            showToast(res.error || "放行失败", "#ef4444");
        }
    } catch (e) {
        showToast("放行防火墙失败: " + e.message, "#ef4444");
    }
}

export async function restartGabRemoteBinding() {
    try {
        showToast("正在平滑重启监听服务...", "#3b82f6");
        await apiCall("/api/remote/restart-server", "POST");
    } catch (e) { }

    // 等待新服务就绪后自动回刷状态
    for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 750));
        try {
            const info = await apiCall("/api/remote/info");
            uiState.currentRemoteInfo = info;
            renderRemotePortalInfo(info);
            await refreshSelectedRemoteQr();
            await refreshState();
            showToast("监听服务已重启并生效", "#10b981");
            return;
        } catch (err) { }
    }
    showToast("请稍后手动刷新页面确认服务状态", "#f59e0b");
}

export async function copyRemoteMobileUrl() {
    const url = uiState.currentQrTargetUrl || `${getGabSelectVal("remoteEndpointSelect")}/m`;
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        showToast("已复制手机端访问链接", "#10b981");
    } catch (e) {
        showToast("复制失败，请手动选中链接复制", "#f59e0b");
    }
}

export function previewMobilePortalLocally() {
    const port = uiState.currentRemoteInfo?.runtime_port || 8765;
    window.open(`http://127.0.0.1:${port}/m`, "_blank", "width=430,height=860");
}
