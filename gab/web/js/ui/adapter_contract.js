// GameAutomationBox (GAB) - 统一适配器 7 大契约可视化渲染器
// 同时服务于「适配器中心 → 可视化规则预览」与「脚本卡片 → 适配器选择弹窗」
import { escapeHtml, getExecutionModeMeta } from "../core/utils.js";

function renderCodeChip(text, variant = "") {
    const cls = variant ? `adapter-chip ${variant}` : "adapter-chip";
    return `<code class="${cls}">${escapeHtml(text)}</code>`;
}

function renderCodeChipList(items, emptyText = "无", variant = "") {
    const list = (items || []).filter(item => item !== null && item !== undefined && String(item).trim() !== "");
    if (!list.length) {
        return `<span class="adapter-muted">${escapeHtml(emptyText)}</span>`;
    }
    return `<span class="adapter-chip-list">${list.map(item => renderCodeChip(String(item), variant)).join("")}</span>`;
}

function renderTagList(items, emptyText = "无", variant = "neutral") {
    const list = (items || []).filter(item => item !== null && item !== undefined && String(item).trim() !== "");
    if (!list.length) {
        return `<span class="adapter-muted">${escapeHtml(emptyText)}</span>`;
    }
    const cls = variant === "neutral" ? "tag adapter-tag-sm" : `tag ${variant} adapter-tag-sm`;
    return `<span class="adapter-chip-list">${list.map(item => `<span class="${cls}">${escapeHtml(String(item))}</span>`).join("")}</span>`;
}

function formatStuckPolicy(policy) {
    const map = {
        terminate_and_next: "终止并继续下一项",
        retry_task: "重试任务",
        ignore: "忽略不强杀",
        abort_queue: "终止并中止队列"
    };
    return map[policy] || policy || "terminate_and_next";
}

export function renderAdapterContractHtml(ad, options = {}) {
    const { showHeader = false, compact = false } = options;
    const det = ad.detection || {};
    const cli = ad.cli_parameters || {};
    const ws = ad.web_service || {};
    const obs = ad.observation || {};
    const wd = obs.default_watchdog || {};
    const cfg = ad.config_schema || {};
    const ver = ad.versioning || {};
    const rt = ad.runtime || {};

    const flags = cli.flags || [];
    const presets = cli.presets || [];
    const configFiles = cfg.config_files || [];
    const taskSequences = cfg.task_sequences || [];
    const envEntries = Object.entries(rt.env || {}).map(([k, v]) => `${k}=${v}`);

    const headerHtml = showHeader ? `
        <div class="adapter-contract-header">
            <div class="adapter-contract-header-top">
                <div class="adapter-contract-title">${escapeHtml(ad.name || ad.adapter_id || "generic")}</div>
                <div class="adapter-chip-list">
                    ${ad.is_builtin ? `<span class="tag adapter-tag-sm">内置基准</span>` : ""}
                    <span class="tag tag-primary adapter-tag-sm">ID: ${escapeHtml(ad.adapter_id || "generic")} · v${escapeHtml(ad.version || "1.0.0")}</span>
                </div>
            </div>
            <div class="adapter-contract-desc">
                ${escapeHtml(ad.description || "通用标准脚本适配器：按统一契约调度进程、探测参数与采集日志。")}
            </div>
        </div>
    ` : "";

    const webServiceHtml = ws.enabled ? `
        <div class="adapter-kv-list">
            <div class="adapter-kv-row">
                <span class="adapter-kv-label">服务状态：</span>
                <span class="tag tag-active adapter-tag-sm">已启用</span>
                <span class="tag adapter-tag-sm">拉起模式: ${escapeHtml(ws.launch_mode === "cli" ? "cli (独立服务)" : "gui (宿主附带)")}</span>
                <span class="tag ${ws.single_instance === false ? "tag-warn" : "tag-primary"} adapter-tag-sm">
                    ${ws.single_instance === false ? "允许多开 (PID 绑定)" : "单实例防冲突"}
                </span>
                ${ws.auto_sync_url !== false ? `<span class="tag tag-primary adapter-tag-sm">自动同步地址</span>` : ""}
            </div>
            <div class="adapter-kv-row">
                <span class="adapter-kv-label">默认端口 / 模板：</span>
                ${renderCodeChip(ws.default_port ? String(ws.default_port) : "未指定", "is-info")}
                ${ws.default_web_url_template ? renderCodeChip(ws.default_web_url_template) : ""}
            </div>
            ${(ws.port_config_path || ws.port_config_field || ws.enabled_config_field) ? `
                <div class="adapter-kv-row">
                    <span class="adapter-kv-label">配置读端口：</span>
                    ${renderCodeChip(ws.port_config_path || "-")}
                    ${ws.port_config_field ? renderCodeChip(ws.port_config_field, "is-success") : ""}
                    ${ws.enabled_config_field ? renderCodeChip(`开关: ${ws.enabled_config_field}`) : ""}
                </div>
            ` : ""}
            <div class="adapter-kv-row">
                <span class="adapter-kv-label">防漂移回收端口：</span>
                ${renderCodeChipList(ws.reclaim_ports, "无", "is-warn")}
            </div>
            <div class="adapter-kv-row">
                <span class="adapter-kv-label">嗅探候选端口：</span>
                ${renderCodeChipList(ws.detect_ports, "无", "is-info")}
            </div>
        </div>
    ` : `
        <div class="adapter-muted">当前适配器未声明内置 Web 服务（<code>web_service.enabled: false</code>）。</div>
    `;

    const presetsHtml = presets.length ? `
        <div class="adapter-subsection">
            <div class="adapter-subsection-title">常用参数预设 (${presets.length})</div>
            <div class="adapter-preset-list">
                ${presets.map(p => `
                    <div class="adapter-preset-item">
                        <div class="adapter-preset-head">
                            <strong>${escapeHtml(p.name || "")}</strong>
                            ${renderCodeChip(p.args || "(无参数)", "is-success")}
                        </div>
                        ${p.desc ? `<div class="adapter-preset-desc">${escapeHtml(p.desc)}</div>` : ""}
                    </div>
                `).join("")}
            </div>
        </div>
    ` : "";

    const flagsHtml = flags.length === 0 ? `
        <div class="adapter-muted">
            未显式声明固定参数${cli.supports_help_probe !== false ? "（运行时将通过 <code>--help</code> 动态探测程序参数）" : "（纯 GUI 工具，已禁用后台 --help 探测）"}。
        </div>
    ` : `
        <table class="table adapter-flags-table">
            <thead>
                <tr>
                    <th class="adapter-col-flag">参数 Flag</th>
                    <th class="adapter-col-label">控件标签</th>
                    <th>说明</th>
                    <th class="adapter-col-default">默认值 / 状态</th>
                </tr>
            </thead>
            <tbody>
                ${flags.map(f => {
                    const flagText = [f.flag, f.alias].filter(Boolean).join(" / ");
                    const valueHint = f.takes_value ? ` ${f.value_hint || "<值>"}` : "";
                    let defaultBadge = `<span class="adapter-muted">关</span>`;
                    if (f.default === true) {
                        defaultBadge = `<span class="adapter-badge-on">默认开启</span>`;
                    } else if (f.default !== false && f.default !== undefined && f.default !== null && String(f.default) !== "") {
                        defaultBadge = renderCodeChip(String(f.default), "is-success");
                    }
                    return `
                    <tr>
                        <td>
                            <code class="adapter-flag-code">${escapeHtml(flagText + valueHint)}</code>
                            ${f.recommended ? `<span class="tag tag-active adapter-tag-sm">推荐</span>` : ""}
                        </td>
                        <td><strong>${escapeHtml(f.label || "")}</strong></td>
                        <td class="adapter-cell-secondary">${escapeHtml(f.description || "")}</td>
                        <td>${defaultBadge}</td>
                    </tr>`;
                }).join("")}
            </tbody>
        </table>
    `;

    const configFilesHtml = configFiles.length ? `
        <div class="adapter-config-list">
            ${configFiles.map(cf => `
                <div class="adapter-config-item">
                    <span class="tag adapter-tag-sm">${escapeHtml((cf.format || "json").toUpperCase())}</span>
                    <strong>${escapeHtml(cf.label || cf.key || "")}</strong>
                    ${renderCodeChip(cf.path || "")}
                </div>
            `).join("")}
        </div>
    ` : `
        <div class="adapter-muted">
            未声明外部配置文件槽位；直接通过工具卡片「启动参数」与「看门狗」运行。
        </div>
    `;

    const taskSequencesHtml = taskSequences.length ? `
        <div class="adapter-subsection">
            <div class="adapter-subsection-title">声明式任务序列映射 (${taskSequences.length})</div>
            <div class="adapter-config-list">
                ${taskSequences.map(ts => `
                    <div class="adapter-config-item">
                        <span class="tag tag-primary adapter-tag-sm">${escapeHtml(ts.instance_mode || "single")}</span>
                        <span class="tag adapter-tag-sm">${escapeHtml(ts.storage_mode || "object_list")}</span>
                        <strong>${escapeHtml(ts.label || ts.key || "")}</strong>
                        ${renderCodeChip(ts.path_template || "")}
                    </div>
                `).join("")}
            </div>
        </div>
    ` : "";

    const wrapClass = compact ? "adapter-contract-root is-compact" : "adapter-contract-root";

    return `
    <div class="${wrapClass}">
        ${headerHtml}

        <div class="adapter-contract-grid">
            <div class="adapter-contract-card">
                <div class="adapter-section-title is-blue">[1] 识别与入口绑定 (Detection)</div>
                <div class="adapter-kv-list">
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">特征文件：</span>
                        ${renderCodeChipList(det.signature_files, "通用全目录扫描", "is-info")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">CLI 入口候选：</span>
                        ${renderCodeChipList(det.cli_candidates, "自动扫描", "is-success")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">GUI 入口候选：</span>
                        ${renderCodeChipList(det.gui_candidates, "无")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">支持后缀 / 权限：</span>
                        ${renderCodeChipList(det.script_extensions, ".exe/.py/.bat/.cmd")}
                        <span class="tag ${det.require_admin_hint ? "tag-warn" : ""} adapter-tag-sm">
                            ${det.require_admin_hint ? "建议管理员权限" : "普通权限即可"}
                        </span>
                    </div>
                </div>
            </div>

            <div class="adapter-contract-card">
                <div class="adapter-section-title is-purple">[2] 运行环境与进程指纹 (Runtime)</div>
                <div class="adapter-kv-list">
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">任务执行模式：</span>
                        ${(() => {
                            const execMeta = getExecutionModeMeta(rt.execution_mode || "cli");
                            return `<span class="tag ${execMeta.tagClass} adapter-tag-sm">${escapeHtml(execMeta.label)}</span>`;
                        })()}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">游戏/模拟器联动：</span>
                        <span class="tag ${rt.requires_game_env === false ? "" : "tag-active"} adapter-tag-sm">
                            ${rt.requires_game_env === false ? "独立服务 (不启停游戏)" : "联动所属游戏生命周期"}
                        </span>
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">前端接管模式：</span>
                        <span class="tag tag-primary adapter-tag-sm">${escapeHtml(rt.takeover_mode || "auto")}</span>
                        ${(rt.window_title_hints && rt.window_title_hints.length) ? renderCodeChipList(rt.window_title_hints, "无", "is-info") : ""}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">关联原生进程：</span>
                        ${renderTagList(rt.associated_processes, "无", "tag-danger")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">解释器特征词：</span>
                        ${renderCodeChipList(rt.process_hints, "无", "is-info")}
                    </div>
                    ${envEntries.length ? `
                        <div class="adapter-kv-row">
                            <span class="adapter-kv-label">附加环境变量：</span>
                            ${renderCodeChipList(envEntries, "无")}
                        </div>
                    ` : ""}
                </div>
            </div>

            <div class="adapter-contract-card">
                <div class="adapter-section-title is-amber">[3] Web 服务与端口守护 (Web Service)</div>
                ${webServiceHtml}
            </div>

            <div class="adapter-contract-card">
                <div class="adapter-section-title is-green">[4] 状态感知与看门狗 (Observation)</div>
                <div class="adapter-kv-list">
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">外部日志路径：</span>
                        ${obs.default_external_log_path ? renderCodeChip(obs.default_external_log_path, "is-info") : ""}
                        ${renderCodeChipList(obs.candidate_log_paths, obs.default_external_log_path ? "" : "仅控制台 stdout/stderr 管道")}
                        <span class="tag adapter-tag-sm">编码: ${escapeHtml(obs.log_encoding || "auto")}</span>
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">完成关键词：</span>
                        ${renderTagList(obs.complete_keywords, "无", "tag-active")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">阻塞关键词：</span>
                        ${renderTagList(obs.blocked_keywords, "无", "tag-danger")}
                    </div>
                    ${(obs.noise_keywords || []).length ? `
                        <div class="adapter-kv-row">
                            <span class="adapter-kv-label">降噪过滤词：</span>
                            ${renderCodeChipList(obs.noise_keywords, "无")}
                        </div>
                    ` : ""}
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">看门狗默认：</span>
                        <span class="adapter-muted">
                            总超时 ${wd.max_duration_minutes ?? 45}m · 静默 ${wd.log_idle_minutes ?? 10}m · 最短运行 ${wd.min_runtime_seconds ?? 5}s · 重试 ${wd.max_retries ?? 1} · 策略 ${escapeHtml(formatStuckPolicy(wd.on_stuck_policy))} · 正常退出码 ${escapeHtml((obs.success_exit_codes || [0]).join(","))}
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <div class="adapter-contract-card">
            <div class="adapter-section-title is-green">[5] 启动契约与 CLI 参数白盒 (CLI Parameters)</div>
            <div class="adapter-kv-row adapter-cli-summary">
                <span class="adapter-kv-label">默认 CLI 参数：</span>
                ${renderCodeChip(cli.default_args || "(无)", "is-success")}
                <span class="adapter-kv-label">GUI 参数：</span>
                ${renderCodeChip(cli.gui_default_args || "(无)")}
                <span class="tag ${cli.supports_help_probe !== false ? "tag-primary" : ""} adapter-tag-sm">
                    ${cli.supports_help_probe !== false ? `启用 ${(cli.help_flags || ["--help"]).join("/")} 探测` : "禁用后台 --help 探测"}
                </span>
            </div>
            ${presetsHtml}
            ${flagsHtml}
        </div>

        <div class="adapter-contract-grid">
            <div class="adapter-contract-card">
                <div class="adapter-section-title is-muted">[6] 外部配置槽位 (Config Schema)</div>
                <div class="adapter-kv-row adapter-schema-status">
                    <span class="adapter-kv-label">结构化编辑：</span>
                    <span class="tag ${cfg.supports_schema_edit ? "tag-active" : ""} adapter-tag-sm">
                        ${cfg.supports_schema_edit ? "已启用" : "只读槽位声明"}
                    </span>
                </div>
                ${configFilesHtml}
                ${taskSequencesHtml}
            </div>

            <div class="adapter-contract-card">
                <div class="adapter-section-title is-muted">[7] 版本与更新契约 (Versioning)</div>
                <div class="adapter-kv-list">
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">版本探测顺序：</span>
                        ${renderCodeChip((ver.probe_order || ["git_head"]).join(" → "), "is-info")}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">版本文件 / 字段：</span>
                        ${renderCodeChipList(ver.version_files, "无")}
                        ${ver.version_field ? renderCodeChip(`字段: ${ver.version_field}`) : ""}
                        ${ver.cli_version_flag ? renderCodeChip(`CLI: ${ver.cli_version_flag}`) : ""}
                    </div>
                    <div class="adapter-kv-row">
                        <span class="adapter-kv-label">更新通道：</span>
                        <span class="tag adapter-tag-sm">${escapeHtml(ver.update_method || "github_release")}</span>
                        ${ver.github_repo ? renderCodeChip(`${ver.github_repo}@${ver.branch || "main"}`, "is-success") : `<span class="adapter-muted">未绑定远程仓库</span>`}
                    </div>
                </div>
            </div>
        </div>
    </div>`;
}
