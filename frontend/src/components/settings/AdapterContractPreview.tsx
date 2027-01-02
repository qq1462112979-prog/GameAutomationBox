import { useMemo, type ReactNode } from "react";
import type {
  AdapterDeleteAction,
  AdapterDetailPayload,
  AdapterDraftResponse,
  AdapterSummaryItem,
} from "../../api/types.js";
import { SectionGroup } from "../ui/FormPrimitives.js";

export type DraftProbeSummary = NonNullable<
  AdapterDraftResponse["probe_summary"]
>;

export interface AdapterOriginMeta {
  isBuiltin: boolean;
  isCatalog: boolean;
  isUserOverride: boolean;
  isDeletable: boolean;
  deleteAction: AdapterDeleteAction;
  badgeLabel: "内置" | "内置 · 已覆写" | "目录" | "目录 · 已覆写" | "自定义";
  badgeClass: string;
}

export function resolveAdapterOrigin(
  item: Pick<
    AdapterSummaryItem | AdapterDetailPayload,
    | "is_builtin"
    | "is_user_override"
    | "is_deletable"
    | "delete_action"
    | "source_layer"
  > | null | undefined
): AdapterOriginMeta {
  const isBuiltin = Boolean(item?.is_builtin);
  const isUserOverride = Boolean(item?.is_user_override);
  const isCatalog = item?.source_layer === "catalog";
  const deleteAction: AdapterDeleteAction =
    item?.delete_action === "none" ||
    item?.delete_action === "reset" ||
    item?.delete_action === "delete"
      ? item.delete_action
      : isBuiltin
        ? isUserOverride
          ? "reset"
          : "none"
        : "delete";
  const isDeletable =
    typeof item?.is_deletable === "boolean"
      ? item.is_deletable
      : deleteAction !== "none";

  if (isBuiltin && isUserOverride) {
    return {
      isBuiltin,
      isCatalog,
      isUserOverride,
      isDeletable,
      deleteAction,
      badgeLabel: "内置 · 已覆写",
      badgeClass:
        "bg-[var(--gab-status-warning-bg)] text-[var(--gab-status-warning-fg)]",
    };
  }
  if (isBuiltin) {
    return {
      isBuiltin,
      isCatalog,
      isUserOverride,
      isDeletable,
      deleteAction,
      badgeLabel: "内置",
      badgeClass: "bg-surface-2 text-ink-muted",
    };
  }
  if (isUserOverride && !isBuiltin) {
    return {
      isBuiltin,
      isCatalog: true,
      isUserOverride,
      isDeletable,
      deleteAction,
      badgeLabel: "目录 · 已覆写",
      badgeClass:
        "bg-[var(--gab-status-warning-bg)] text-[var(--gab-status-warning-fg)]",
    };
  }
  if (isCatalog) {
    return {
      isBuiltin,
      isCatalog,
      isUserOverride,
      isDeletable,
      deleteAction,
      badgeLabel: "目录",
      badgeClass: "bg-surface-2 text-accent-fg",
    };
  }
  return {
    isBuiltin,
    isCatalog,
    isUserOverride,
    isDeletable,
    deleteAction,
    badgeLabel: "自定义",
    badgeClass: "bg-accent-bg text-accent-fg",
  };
}

export function formatModeLabel(mode: string | undefined): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (normalized === "cli") return "CLI";
  if (normalized === "config_driven") return "配置驱动";
  if (normalized === "gui_observe") return "GUI 观测";
  if (normalized === "auto") return "自动识别";
  return mode?.trim() || "—";
}

export function formatTakeoverMode(mode: string | undefined): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (!normalized) return "—";
  if (normalized === "none") return "无接管";
  if (normalized === "window") return "窗口接管";
  if (normalized === "web") return "Web 接管";
  if (normalized === "web_ui") return "Web UI 接管";
  if (normalized === "webui") return "WebUI 接管";
  if (normalized === "native_window") return "原生窗口接管";
  if (normalized === "auto") return "自动识别";
  return mode?.trim() || "—";
}

function formatStuckPolicy(policy: string): string {
  if (policy === "terminate_and_next") return "终止并继续下一项";
  if (policy === "ignore") return "忽略不强杀";
  if (policy === "abort_queue") return "终止并中止队列";
  return policy || "terminate_and_next";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asText(item))
    .filter((item) => item.length > 0);
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function ContractRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
      <span className="shrink-0 text-[10px] text-ink-muted">{label}：</span>
      <span className="min-w-0 flex-1 text-[11px] leading-5 text-ink-secondary">
        {children}
      </span>
    </div>
  );
}

function ContractChipList({
  items,
  empty = "无",
}: {
  items: readonly string[];
  empty?: string;
}) {
  if (items.length === 0) {
    return <span className="text-[11px] text-ink-muted">{empty}</span>;
  }
  return (
    <span className="inline-flex flex-wrap gap-1">
      {items.map((item, index) => (
        <code
          key={`${index}-${item}`}
          className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary"
        >
          {item}
        </code>
      ))}
    </span>
  );
}

function ContractCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-opt-md bg-surface-3 p-3">
      <p className="text-[11px] font-medium text-ink-primary">{title}</p>
      <div className="mt-2 space-y-1.5">{children}</div>
    </div>
  );
}

export interface AdapterContractPreviewProps {
  detail: AdapterDetailPayload | null;
  activeId: string;
  probeSummary?: DraftProbeSummary | null;
}

/**
 * Shared 7-dimension Adapter Contract Preview & optional local-directory probe summary.
 * Reused across both the Adapter Detail View and Draft Builder flow.
 */
export function AdapterContractPreview({
  detail,
  activeId,
  probeSummary,
}: AdapterContractPreviewProps) {
  const origin = resolveAdapterOrigin(detail);

  const contract = useMemo(() => {
    if (!detail) return null;
    const det = asRecord(detail.detection);
    const cli = asRecord(detail.cli_parameters);
    const ws = asRecord(detail.web_service);
    const obs = asRecord(detail.observation);
    const wd = asRecord(obs.default_watchdog);
    const cfg = asRecord(detail.config_schema);
    const ver = asRecord(detail.versioning);
    const rt = asRecord(detail.runtime);

    const flags = Array.isArray(cli.flags) ? cli.flags.map(asRecord) : [];
    const presets = Array.isArray(cli.presets)
      ? cli.presets.map(asRecord)
      : [];
    const configFiles = Array.isArray(cfg.config_files)
      ? cfg.config_files.map(asRecord)
      : [];
    const taskSequences = Array.isArray(cfg.task_sequences)
      ? cfg.task_sequences.map(asRecord)
      : [];
    const envEntries = Object.entries(asRecord(rt.env)).map(
      ([key, value]) => `${key}=${asText(value)}`
    );
    const successExitCodes = Array.isArray(obs.success_exit_codes)
      ? obs.success_exit_codes.map(asText).filter(Boolean)
      : [];
    const helpFlags = asStringList(cli.help_flags);

    return {
      detection: {
        signatureFiles: asStringList(det.signature_files),
        cliCandidates: asStringList(det.cli_candidates),
        guiCandidates: asStringList(det.gui_candidates),
        scriptExtensions: asStringList(det.script_extensions),
        requireAdminHint: det.require_admin_hint === true,
      },
      cli: {
        defaultArgs: asText(cli.default_args),
        guiDefaultArgs: asText(cli.gui_default_args),
        supportsHelpProbe: cli.supports_help_probe !== false,
        helpFlags: helpFlags.length > 0 ? helpFlags : ["--help", "-h"],
        presetsCount: presets.length,
        flagsCount: flags.length,
      },
      config: {
        supportsSchemaEdit: cfg.supports_schema_edit === true,
        files: configFiles.map((file) => ({
          format: asText(file.format) || "json",
          label: asText(file.label) || asText(file.key),
          path: asText(file.path),
        })),
        taskSequences: taskSequences.map((seq) => ({
          label: asText(seq.label) || asText(seq.key),
          instanceMode: asText(seq.instance_mode) || "single",
          storageMode: asText(seq.storage_mode) || "object_list",
          pathTemplate: asText(seq.path_template),
        })),
      },
      observation: {
        externalLogPath: asText(obs.default_external_log_path),
        candidateLogPaths: asStringList(obs.candidate_log_paths),
        logEncoding: asText(obs.log_encoding) || "auto",
        completeKeywords: asStringList(obs.complete_keywords),
        blockedKeywords: asStringList(obs.blocked_keywords),
        noiseKeywords: asStringList(obs.noise_keywords),
        successExitCodes:
          successExitCodes.length > 0 ? successExitCodes : ["0"],
        watchdog: {
          maxDurationMinutes: asNumber(wd.max_duration_minutes, 45),
          logIdleMinutes: asNumber(wd.log_idle_minutes, 10),
          minRuntimeSeconds: asNumber(wd.min_runtime_seconds, 5),
          maxRetries: asNumber(wd.max_retries, 1),
          onStuckPolicy: formatStuckPolicy(asText(wd.on_stuck_policy)),
        },
      },
      process: {
        executionMode:
          asText(rt.execution_mode) ||
          detail.execution_mode ||
          probeSummary?.execution_mode ||
          "cli",
        associatedProcesses: asStringList(rt.associated_processes),
        processHints: asStringList(rt.process_hints),
        envEntries,
        requiresGameEnv: rt.requires_game_env !== false,
        windowTitleHints: asStringList(rt.window_title_hints),
      },
      takeover: {
        takeoverMode:
          asText(rt.takeover_mode) || detail.takeover_mode || "auto",
        webEnabled: ws.enabled === true,
        launchMode: asText(ws.launch_mode) || "gui",
        singleInstance: ws.single_instance !== false,
        autoSyncUrl: ws.auto_sync_url !== false,
        defaultPort: asNumber(ws.default_port, 0),
        defaultWebUrlTemplate: asText(ws.default_web_url_template),
        portConfigPath: asText(ws.port_config_path),
        portConfigField: asText(ws.port_config_field),
        enabledConfigField: asText(ws.enabled_config_field),
        reclaimPorts: asStringList(ws.reclaim_ports),
        detectPorts: asStringList(ws.detect_ports),
      },
      versioning: {
        probeOrder: asStringList(ver.probe_order),
        versionFiles: asStringList(ver.version_files),
        versionField: asText(ver.version_field),
        cliVersionFlag: asText(ver.cli_version_flag),
        updateMethod: asText(ver.update_method) || "github_release",
        githubRepo: asText(ver.github_repo),
        branch: asText(ver.branch) || "main",
      },
    };
  }, [detail, probeSummary?.execution_mode]);

  if (!probeSummary && !contract) return null;

  return (
    <div className="space-y-3" data-testid="adapter-contract-preview">
      {probeSummary ? (
        <SectionGroup title="目录探测摘要">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="min-w-0">
              <p className="text-[10px] text-ink-muted">执行模式</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                {formatModeLabel(probeSummary.execution_mode)}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[10px] text-ink-muted">CLI 参数数量</p>
              <p className="optical-tabular mt-0.5 font-mono text-[11px] text-ink-primary">
                {typeof probeSummary.flags_count === "number"
                  ? probeSummary.flags_count
                  : 0}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[10px] text-ink-muted">GitHub 仓库</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                {probeSummary.github_repo?.trim() || "—"}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[10px] text-ink-muted">版本</p>
              <p className="optical-tabular mt-0.5 truncate font-mono text-[11px] text-ink-primary">
                {probeSummary.current_version?.trim() || "—"}
              </p>
            </div>
          </div>
          {probeSummary.root_dir ? (
            <p className="mt-2 truncate font-mono text-[10px] text-ink-muted">
              扫描目录: {probeSummary.root_dir}
            </p>
          ) : null}
          {Array.isArray(probeSummary.manual_todo) &&
          probeSummary.manual_todo.length > 0 ? (
            <div className="mt-3">
              <p className="text-[10px] font-medium text-ink-secondary">
                待人工确认清单
              </p>
              <ul className="mt-1.5 space-y-1">
                {probeSummary.manual_todo.map((todo, index) => (
                  <li
                    key={`${index}-${todo}`}
                    className="flex items-start gap-2 text-[11px] leading-5 text-ink-secondary"
                  >
                    <span
                      className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-[3px] bg-surface-3"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words">{todo}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </SectionGroup>
      ) : null}

      {detail && contract ? (
        <SectionGroup title="7 维适配器契约预览">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <ContractCard title="[1] 基本信息">
              <ContractRow label="适配器 ID">
                <code className="font-mono text-[10px] text-ink-primary">
                  {asText(detail.adapter_id) || activeId || "—"}
                </code>
              </ContractRow>
              <ContractRow label="名称 / 版本">
                {asText(detail.name) || "—"} · v
                {asText(detail.version).replace(/^v/i, "") || "1.0.0"}
              </ContractRow>
              <ContractRow label="作者">
                {asText(detail.author) || "GAB"}
              </ContractRow>
              <ContractRow label="来源">
                {origin.badgeLabel}
                {asText(detail._file_path)
                  ? ` · ${asText(detail._file_path)}`
                  : ""}
              </ContractRow>
              <ContractRow label="描述">
                {asText(detail.description) ||
                  "通用标准脚本适配器：按统一契约调度进程、探测参数与采集日志。"}
              </ContractRow>
            </ContractCard>

            <ContractCard title="[2] 执行模式与入口">
              <ContractRow label="执行模式">
                {formatModeLabel(contract.process.executionMode)}
              </ContractRow>
              <ContractRow label="特征文件">
                <ContractChipList
                  items={contract.detection.signatureFiles}
                  empty="通用全目录扫描"
                />
              </ContractRow>
              <ContractRow label="CLI 入口候选">
                <ContractChipList
                  items={contract.detection.cliCandidates}
                  empty="自动扫描"
                />
              </ContractRow>
              <ContractRow label="GUI 入口候选">
                <ContractChipList items={contract.detection.guiCandidates} />
              </ContractRow>
              <ContractRow label="支持后缀 / 权限">
                <ContractChipList
                  items={contract.detection.scriptExtensions}
                  empty=".exe/.py/.bat/.cmd"
                />
                <span className="ml-1 text-[10px] text-ink-muted">
                  {contract.detection.requireAdminHint
                    ? "建议管理员权限"
                    : "普通权限即可"}
                </span>
              </ContractRow>
              <ContractRow label="默认 CLI / GUI 参数">
                <ContractChipList
                  items={[
                    contract.cli.defaultArgs || "(无)",
                    `GUI: ${contract.cli.guiDefaultArgs || "(无)"}`,
                  ]}
                />
              </ContractRow>
              <ContractRow label="帮助探测">
                {contract.cli.supportsHelpProbe
                  ? `启用 ${contract.cli.helpFlags.join("/")} 探测`
                  : "禁用后台 --help 探测"}
                {contract.cli.flagsCount > 0
                  ? ` · 声明 ${contract.cli.flagsCount} 个参数`
                  : ""}
                {contract.cli.presetsCount > 0
                  ? ` · ${contract.cli.presetsCount} 组预设`
                  : ""}
              </ContractRow>
            </ContractCard>

            <ContractCard title="[3] 配置模式">
              <ContractRow label="结构化编辑">
                {contract.config.supportsSchemaEdit ? "已启用" : "只读槽位声明"}
              </ContractRow>
              <ContractRow label="配置文件槽位">
                {contract.config.files.length > 0 ? (
                  <span className="flex flex-col gap-1">
                    {contract.config.files.map((file, index) => (
                      <span
                        key={`${index}-${file.path}`}
                        className="flex flex-wrap items-center gap-1"
                      >
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px]">
                          {file.format.toUpperCase()}
                        </span>
                        <span className="text-[11px]">
                          {file.label || file.path}
                        </span>
                        <code className="font-mono text-[10px] text-ink-muted">
                          {file.path}
                        </code>
                      </span>
                    ))}
                  </span>
                ) : (
                  "未声明外部配置文件槽位；直接通过工具卡片启动参数与看门狗运行"
                )}
              </ContractRow>
              <ContractRow label="任务序列映射">
                {contract.config.taskSequences.length > 0 ? (
                  <span className="flex flex-col gap-1">
                    {contract.config.taskSequences.map((seq, index) => (
                      <span
                        key={`${index}-${seq.label}`}
                        className="flex flex-wrap items-center gap-1"
                      >
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px]">
                          {seq.instanceMode}
                        </span>
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px]">
                          {seq.storageMode}
                        </span>
                        <span className="text-[11px]">
                          {seq.label || "任务序列"}
                        </span>
                        {seq.pathTemplate ? (
                          <code className="font-mono text-[10px] text-ink-muted">
                            {seq.pathTemplate}
                          </code>
                        ) : null}
                      </span>
                    ))}
                  </span>
                ) : (
                  "未声明任务序列映射"
                )}
              </ContractRow>
            </ContractCard>

            <ContractCard title="[4] 日志与看门狗">
              <ContractRow label="外部日志路径">
                <ContractChipList
                  items={
                    contract.observation.externalLogPath
                      ? [
                          contract.observation.externalLogPath,
                          ...contract.observation.candidateLogPaths,
                        ]
                      : contract.observation.candidateLogPaths
                  }
                  empty="仅控制台 stdout/stderr 管道"
                />
                <span className="ml-1 text-[10px] text-ink-muted">
                  编码: {contract.observation.logEncoding}
                </span>
              </ContractRow>
              <ContractRow label="完成关键词">
                <ContractChipList items={contract.observation.completeKeywords} />
              </ContractRow>
              <ContractRow label="阻塞关键词">
                <ContractChipList items={contract.observation.blockedKeywords} />
              </ContractRow>
              {contract.observation.noiseKeywords.length > 0 ? (
                <ContractRow label="降噪过滤词">
                  <ContractChipList items={contract.observation.noiseKeywords} />
                </ContractRow>
              ) : null}
              <ContractRow label="看门狗默认">
                总超时 {contract.observation.watchdog.maxDurationMinutes}m · 静默{" "}
                {contract.observation.watchdog.logIdleMinutes}m · 最短运行{" "}
                {contract.observation.watchdog.minRuntimeSeconds}s · 重试{" "}
                {contract.observation.watchdog.maxRetries} · 策略{" "}
                {contract.observation.watchdog.onStuckPolicy} · 正常退出码{" "}
                {contract.observation.successExitCodes.join(",")}
              </ContractRow>
            </ContractCard>

            <ContractCard title="[5] 进程特征">
              <ContractRow label="关联原生进程">
                <ContractChipList items={contract.process.associatedProcesses} />
              </ContractRow>
              <ContractRow label="解释器特征词">
                <ContractChipList items={contract.process.processHints} />
              </ContractRow>
              <ContractRow label="游戏/模拟器联动">
                {contract.process.requiresGameEnv
                  ? "联动所属游戏生命周期"
                  : "独立服务 (不启停游戏)"}
              </ContractRow>
              {contract.process.envEntries.length > 0 ? (
                <ContractRow label="附加环境变量">
                  <ContractChipList items={contract.process.envEntries} />
                </ContractRow>
              ) : null}
              {contract.process.windowTitleHints.length > 0 ? (
                <ContractRow label="窗口标题提示">
                  <ContractChipList items={contract.process.windowTitleHints} />
                </ContractRow>
              ) : null}
            </ContractCard>

            <ContractCard title="[6] 接管能力">
              <ContractRow label="前端接管模式">
                {formatTakeoverMode(contract.takeover.takeoverMode)}
                {contract.process.windowTitleHints.length > 0
                  ? ` · 标题提示 ${contract.process.windowTitleHints.join(", ")}`
                  : ""}
              </ContractRow>
              <ContractRow label="Web 服务">
                {contract.takeover.webEnabled ? (
                  <>
                    <span className="text-status-success">已启用</span>
                    {" · "}拉起模式{" "}
                    {contract.takeover.launchMode === "cli"
                      ? "cli (独立服务)"
                      : "gui (宿主附带)"}
                    {" · "}
                    {contract.takeover.singleInstance
                      ? "单实例防冲突"
                      : "允许多开 (PID 绑定)"}
                    {contract.takeover.autoSyncUrl ? " · 自动同步地址" : ""}
                  </>
                ) : (
                  "未声明内置 Web 服务"
                )}
              </ContractRow>
              {contract.takeover.webEnabled ? (
                <>
                  <ContractRow label="默认端口 / 模板">
                    <ContractChipList
                      items={[
                        contract.takeover.defaultPort > 0
                          ? String(contract.takeover.defaultPort)
                          : "未指定",
                        ...(contract.takeover.defaultWebUrlTemplate
                          ? [contract.takeover.defaultWebUrlTemplate]
                          : []),
                      ]}
                    />
                  </ContractRow>
                  {contract.takeover.portConfigPath ||
                  contract.takeover.portConfigField ||
                  contract.takeover.enabledConfigField ? (
                    <ContractRow label="配置读端口">
                      <ContractChipList
                        items={[
                          contract.takeover.portConfigPath || "-",
                          ...(contract.takeover.portConfigField
                            ? [contract.takeover.portConfigField]
                            : []),
                          ...(contract.takeover.enabledConfigField
                            ? [`开关: ${contract.takeover.enabledConfigField}`]
                            : []),
                        ]}
                      />
                    </ContractRow>
                  ) : null}
                  <ContractRow label="防漂移回收端口">
                    <ContractChipList items={contract.takeover.reclaimPorts} />
                  </ContractRow>
                  <ContractRow label="嗅探候选端口">
                    <ContractChipList items={contract.takeover.detectPorts} />
                  </ContractRow>
                </>
              ) : null}
            </ContractCard>

            <ContractCard title="[7] 更新来源">
              <ContractRow label="版本探测顺序">
                <ContractChipList
                  items={
                    contract.versioning.probeOrder.length > 0
                      ? contract.versioning.probeOrder
                      : ["git_head"]
                  }
                />
              </ContractRow>
              <ContractRow label="版本文件 / 字段">
                <ContractChipList
                  items={[
                    ...contract.versioning.versionFiles,
                    ...(contract.versioning.versionField
                      ? [`字段: ${contract.versioning.versionField}`]
                      : []),
                    ...(contract.versioning.cliVersionFlag
                      ? [`CLI: ${contract.versioning.cliVersionFlag}`]
                      : []),
                  ]}
                />
              </ContractRow>
              <ContractRow label="更新通道">
                {contract.versioning.updateMethod}
                {contract.versioning.githubRepo ? (
                  <code className="ml-1 font-mono text-[10px] text-status-success">
                    {contract.versioning.githubRepo}@{contract.versioning.branch}
                  </code>
                ) : (
                  <span className="ml-1 text-[10px] text-ink-muted">
                    未绑定远程仓库
                  </span>
                )}
              </ContractRow>
            </ContractCard>
          </div>
        </SectionGroup>
      ) : null}
    </div>
  );
}

export default AdapterContractPreview;
