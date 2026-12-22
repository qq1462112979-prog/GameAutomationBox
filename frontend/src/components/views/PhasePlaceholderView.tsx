import { useState } from "react";
import { ExternalLink, Globe, Palette, ShieldCheck, Type } from "lucide-react";
import type {
  NavView,
  QueueState,
  RunningToolSnapshot,
} from "../../api/types.js";
import {
  OpticalSegmentedControl,
  useOpticalConfig,
  type OpticalFontPreset,
  type OpticalSegmentedOption,
  type OpticalTheme,
} from "../../optical/react/index.js";
import { useGabStore } from "../../store/realtimeStore.js";

export interface PhasePlaceholderViewProps {
  view: NavView;
}

const THEME_OPTIONS: readonly OpticalSegmentedOption<OpticalTheme>[] = [
  { value: "oled", label: "OLED" },
  { value: "white", label: "White" },
  { value: "deep-cyan", label: "Deep Cyan" },
  { value: "eclipse-red", label: "Eclipse Red" },
];

const FONT_OPTIONS: readonly OpticalSegmentedOption<OpticalFontPreset>[] = [
  { value: "geist", label: "Geist" },
  { value: "inter", label: "Inter" },
];

function settingsPillClass(active: boolean): string {
  return [
    "optical-tabular inline-flex h-7 min-w-[5.25rem] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-colors duration-150 cursor-pointer",
    active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal",
  ].join(" ");
}

function countAdapters(adapters: Record<string, unknown> | unknown[]): number {
  if (Array.isArray(adapters)) return adapters.length;
  return adapters ? Object.keys(adapters).length : 0;
}

function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-opt-md bg-surface-2 px-4 py-3">
      <dt className="gab-eyebrow">{label}</dt>
      <dd className="optical-tabular mt-1 truncate font-mono text-base text-ink-primary">
        {value}
      </dd>
      {hint ? (
        <p className="mt-0.5 truncate text-[11px] text-ink-subtle">{hint}</p>
      ) : null}
    </div>
  );
}

function ReadoutChip({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="min-w-0 rounded-opt-md bg-surface-3 px-3 py-2">
      <dt className="gab-eyebrow">{label}</dt>
      <dd className="optical-tabular mt-1 truncate font-mono text-xs text-ink-primary">
        {value}
      </dd>
    </div>
  );
}

function ViewHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-3xl">
        <p className="gab-eyebrow">{eyebrow}</p>
        <h1 className="optical-display-cjk mt-1 text-2xl text-ink-primary">
          {title}
        </h1>
        <p className="mt-1.5 text-xs leading-5 text-ink-muted">{description}</p>
      </div>
      <span className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-3 text-[11px] text-ink-muted">
        实时数据占位
      </span>
    </header>
  );
}

function DashboardPlaceholder() {
  const { state, stateLoaded } = useGabStore();
  const queues = state.config?.queues ?? [];
  const schedules = state.config?.schedules ?? [];
  const queue: QueueState = state.queue_state ?? { running: false };
  const runningMap: Record<string, RunningToolSnapshot> =
    state.running_tools ?? ({} as Record<string, RunningToolSnapshot>);
  const runningTasks = Object.values(runningMap).filter(
    (item) => item.run_kind !== "service"
  ).length;
  const queueLabel = queue.running ? "运行中" : "空闲";
  const stepText =
    queue.total_steps !== undefined
      ? `${queue.current_step_index ?? 0} / ${queue.total_steps}`
      : "—";
  const waitText =
    typeof queue.wait_remaining_seconds === "number"
      ? `${queue.wait_remaining_seconds}s`
      : "—";

  return (
    <div className="space-y-4" data-testid="view-dashboard">
      <ViewHeader
        eyebrow="PHASE 1 · DASHBOARD PLACEHOLDER"
        title="任务序列"
        description="当前展示后端实时队列、计划与运行计数；完整流水线与拖拽排序将在后续迁移阶段接管。"
      />

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="gab-eyebrow">LIVE COUNTS</p>
            <h2 className="mt-1 text-base font-medium text-ink-primary">
              任务与队列实时概览
            </h2>
          </div>
          <span className="font-mono text-[11px] text-ink-subtle">
            {stateLoaded ? "已同步 /api/state" : "等待首次同步"}
          </span>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label="队列 Queues"
            value={String(queues.length)}
            hint="config.queues"
          />
          <StatTile
            label="计划 Schedules"
            value={String(schedules.length)}
            hint="config.schedules"
          />
          <StatTile
            label="Queue State"
            value={queueLabel}
            hint={
              queue.queue_name
                ? `${queue.queue_name} · running=${String(queue.running)}`
                : `running=${String(queue.running)}`
            }
          />
          <StatTile
            label="运行中任务"
            value={String(runningTasks)}
            hint="running_tools（排除常驻服务）"
          />
        </dl>

        <div className="mt-3 rounded-opt-md bg-surface-2 p-4">
          <p className="gab-eyebrow">QUEUE STATE DETAIL</p>
          <dl className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <ReadoutChip
              label="队列名称"
              value={queue.queue_name || "—"}
            />
            <ReadoutChip label="步骤进度" value={stepText} />
            <ReadoutChip
              label="当前工具"
              value={queue.current_tool_name || "—"}
            />
            <ReadoutChip label="等待剩余" value={waitText} />
          </dl>
        </div>
      </section>

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="gab-eyebrow">PHASE 2 ROADMAP</p>
            <h2 className="mt-1 text-base font-medium text-ink-primary">
              后续迁移说明
            </h2>
          </div>
          <span className="optical-tabular inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
            #47
          </span>
        </div>
        <p className="mt-2 text-xs leading-5 text-ink-muted">
          Phase 2 完整任务序列 CRUD 将继续复用当前实时计数；#47
          统一拖拽排序模型与 .optical-luma-list 亮度列表将在后续迁移中替换当前只读占位。
        </p>
      </section>
    </div>
  );
}

function ToolsPlaceholder() {
  const { state } = useGabStore();
  const [selectedId, setSelectedId] = useState("");

  const games = state.config?.games ?? [];
  const tools = state.config?.tools ?? [];
  const adapterCount = countAdapters(state.adapters ?? []);
  const preview = tools.slice(0, 8);
  const activeId = preview.some((tool) => tool.id === selectedId)
    ? selectedId
    : preview[0]?.id ?? "";

  return (
    <div className="space-y-4" data-testid="view-tools">
      <ViewHeader
        eyebrow="PHASE 1 · TOOLS PLACEHOLDER"
        title="脚本库"
        description="实时汇总游戏、脚本卡片与适配器数量，并预览当前已配置的脚本卡片。"
      />

      <section className="rounded-2xl bg-surface-1 p-5">
        <div>
          <p className="gab-eyebrow">LIBRARY COUNTS</p>
          <h2 className="mt-1 text-base font-medium text-ink-primary">
            资产概览
          </h2>
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatTile
            label="游戏 Games"
            value={String(games.length)}
            hint="config.games"
          />
          <StatTile
            label="脚本 Tools"
            value={String(tools.length)}
            hint="config.tools"
          />
          <StatTile
            label="适配器 Adapters"
            value={String(adapterCount)}
            hint="adapters"
          />
        </dl>
      </section>

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="gab-eyebrow">CONFIGURED TOOLS · MAX 8</p>
            <h2 className="mt-1 text-base font-medium text-ink-primary">
              脚本卡片预览
            </h2>
          </div>
          <span className="optical-tabular shrink-0 whitespace-nowrap font-mono text-[11px] text-ink-subtle">
            {tools.length > 0 ? `显示 ${preview.length} / ${tools.length}` : "0 项"}
          </span>
        </div>

        {preview.length > 0 ? (
          <div
            className="optical-luma-list mt-4 space-y-0.5"
            role="listbox"
            aria-label="已配置脚本卡片预览"
          >
            {preview.map((tool) => {
              const selected = tool.id === activeId;
              return (
                <button
                  key={tool.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-selected={selected ? "true" : "false"}
                  onClick={() => setSelectedId(tool.id)}
                  className="optical-luma-item flex w-full items-center gap-2.5 rounded-opt-sm px-2.5 py-2 text-left cursor-pointer"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-fg"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-ink-primary">
                      {tool.name}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-subtle">
                      {tool.id} · {tool.adapter_id ?? "未绑定适配器"} ·{" "}
                      {tool.execution_mode ?? "preset"}
                    </span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-ink-subtle">
                    {tool.game_id ?? "—"}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="mt-4 rounded-opt-md bg-surface-2 px-4 py-5 text-xs leading-5 text-ink-muted">
            尚未配置脚本卡片。完成 Phase 2 脚本库迁移后，可在此直接管理参数、执行模式与看门狗策略。
          </p>
        )}
      </section>

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="gab-eyebrow">PHASE 2 · #45 / #46</p>
            <h2 className="mt-1 text-base font-medium text-ink-primary">
              脚本库迁移说明
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
              #45
            </span>
            <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
              #46
            </span>
          </div>
        </div>
        <p className="mt-2 text-xs leading-5 text-ink-muted">
          #45 字体角色与 .optical-tabular 已接入；#46 将迁移 OpticalCollapse
          卡片工作台、.optical-spatial-dock 与 Game / Tool / Process 三层职责分离。
        </p>
      </section>
    </div>
  );
}

function WebUiPlaceholder() {
  const { state } = useGabStore();
  const runningMap: Record<string, RunningToolSnapshot> =
    state.running_tools ?? ({} as Record<string, RunningToolSnapshot>);
  const services = Object.entries(runningMap).flatMap<{
    toolId: string;
    item: RunningToolSnapshot;
    port: number;
  }>(([toolId, item]) => {
    const port = item.web_port;
    if (typeof port !== "number" || port <= 0) return [];
    return [{ toolId, item, port }];
  });

  return (
    <div className="space-y-4" data-testid="view-webui">
      <ViewHeader
        eyebrow="PHASE 1 · WEBUI TAKEOVER"
        title="WebUI 接管"
        description="列出当前运行中且暴露 web_port 的工具服务，并提供本机直连入口。"
      />

      {services.length > 0 ? (
        <section className="rounded-2xl bg-surface-1 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="gab-eyebrow">LIVE WEB SERVICES</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                在线 WebUI 服务
              </h2>
            </div>
            <span className="optical-tabular inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-3 py-1 font-mono text-[11px] text-ink-secondary">
              {services.length} 个服务
            </span>
          </div>

          <ul className="mt-4 space-y-2.5">
            {services.map(({ toolId, item, port }) => {
              const url = `http://127.0.0.1:${port}`;
              return (
                <li
                  key={toolId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-opt-md bg-surface-2 p-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-success"
                        aria-hidden="true"
                      />
                      <h3 className="min-w-0 truncate text-sm font-medium text-ink-primary">
                        {item.tool_name || toolId}
                      </h3>
                      {item.run_kind === "service" ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted">
                          常驻服务
                        </span>
                      ) : null}
                    </div>
                    <p className="optical-tabular mt-1 truncate font-mono text-[11px] text-ink-muted">
                      {url}
                      {typeof item.pid === "number" ? ` · PID ${item.pid}` : ""}
                      {item.mode_label ? ` · ${item.mode_label}` : ""}
                    </p>
                  </div>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`打开 ${url}`}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    打开 WebUI
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <section className="rounded-2xl bg-surface-1 p-8 text-center">
          <Globe
            className="mx-auto h-7 w-7 text-ink-subtle"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-sm font-medium text-ink-primary">
            暂无在线 WebUI 服务
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-ink-muted">
            当脚本卡片以 Web 托管服务运行并暴露 web_port 后，会在此处显示服务地址与直接打开链接。
          </p>
        </section>
      )}
    </div>
  );
}

function SettingsPlaceholder() {
  const { config, updateConfig, refractionMode } = useOpticalConfig();
  const { state, stateLoaded, instanceInfo, selfUpdate } = useGabStore();

  const tray = state.tray_status;
  const trayActive = Boolean(tray?.active);
  const traySupported = Boolean(tray?.supported);
  const trayLabel = trayActive ? "运行中" : traySupported ? "未激活" : "不支持";
  const trayDot = trayActive
    ? "bg-status-success"
    : traySupported
      ? "bg-status-warning"
      : "bg-ink-subtle";
  const hasUpdate = Boolean(selfUpdate?.last_check?.has_update);
  const lastCheckError = selfUpdate?.last_check?.error ?? "";
  const updateLabel = !selfUpdate
    ? "待检测"
    : hasUpdate
      ? "发现新版本"
      : selfUpdate.last_check
        ? "已是最新"
        : "待检测";
  const installMode = selfUpdate
    ? selfUpdate.is_portable
      ? "portable"
      : selfUpdate.is_git_source
        ? "git_source"
        : "source"
    : "—";

  return (
    <div className="space-y-4" data-testid="view-settings">
      <ViewHeader
        eyebrow="PHASE 1 · SETTINGS PLACEHOLDER"
        title="全局设置"
        description="4D 光学外观、系统托盘与 GAB 本体更新状态均直接读取实时后端数据。"
      />

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Palette className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
            <div className="min-w-0">
              <p className="gab-eyebrow">4D OPTICAL LAB</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                光学主题与字体实验室
              </h2>
            </div>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
            refract: {refractionMode}
          </span>
        </div>

        <div className="mt-4 rounded-opt-md bg-surface-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
                <Type className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                主题模式
              </p>
              <p className="mt-0.5 text-[11px] text-ink-muted">
                HTML data-theme · OLED / White / Deep Cyan / Eclipse Red
              </p>
            </div>
            <OpticalSegmentedControl
              options={THEME_OPTIONS}
              value={config.theme}
              onChange={(theme: OpticalTheme) => updateConfig({ theme })}
              ariaLabel="主题模式"
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-divider pt-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-primary">字体预设</p>
              <p className="mt-0.5 text-[11px] text-ink-muted">
                HTML data-font · Geist / Inter
              </p>
            </div>
            <OpticalSegmentedControl
              options={FONT_OPTIONS}
              value={config.font}
              onChange={(font: OpticalFontPreset) => updateConfig({ font })}
              ariaLabel="字体预设"
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-divider pt-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-primary">
                棱镜与环境呼吸
              </p>
              <p className="mt-0.5 text-[11px] text-ink-muted">
                APO 单色聚光 / Ambient 环境光谱
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={config.prism === "apo"}
                onClick={() =>
                  updateConfig({
                    prism: config.prism === "apo" ? "on" : "apo",
                  })
                }
                className={settingsPillClass(config.prism === "apo")}
                title="切换色散棱镜 / APO 单色聚光"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    config.prism === "apo" ? "bg-accent-fg" : "bg-ink-subtle"
                  }`}
                  aria-hidden="true"
                />
                APO
              </button>
              <button
                type="button"
                aria-pressed={config.ambient === "on"}
                onClick={() =>
                  updateConfig({
                    ambient: config.ambient === "on" ? "off" : "on",
                  })
                }
                className={settingsPillClass(config.ambient === "on")}
                title="切换环境光谱呼吸"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    config.ambient === "on" ? "bg-accent-fg" : "bg-ink-subtle"
                  }`}
                  aria-hidden="true"
                />
                Ambient
              </button>
            </div>
          </div>

          <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-divider pt-3 sm:grid-cols-4">
            <ReadoutChip label="data-theme" value={config.theme} />
            <ReadoutChip label="data-font" value={config.font} />
            <ReadoutChip label="data-prism" value={config.prism} />
            <ReadoutChip label="data-ambient" value={config.ambient} />
          </dl>
        </div>
      </section>

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="gab-eyebrow">RUNTIME STATUS</p>
            <h2 className="mt-1 text-base font-medium text-ink-primary">
              托盘与自更新状态
            </h2>
          </div>
          <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-ink-subtle">
            {stateLoaded ? "live" : "syncing"}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0 rounded-opt-md bg-surface-2 p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-xs font-medium text-ink-primary">
                系统托盘 tray_status
              </h3>
              <span className="inline-flex min-w-[5.25rem] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-surface-3 px-2.5 py-1 text-[11px] text-ink-secondary">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${trayDot}`}
                  aria-hidden="true"
                />
                {trayLabel}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              <ReadoutChip label="supported" value={String(traySupported)} />
              <ReadoutChip label="active" value={String(trayActive)} />
              <ReadoutChip label="state" value={tray?.state || "—"} />
              <ReadoutChip
                label="tooltip"
                value={tray?.tooltip || "—"}
              />
            </dl>
          </div>

          <div className="min-w-0 rounded-opt-md bg-surface-2 p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-xs font-medium text-ink-primary">
                GAB 本体更新 selfUpdate
              </h3>
              <span
                className={`inline-flex min-w-[5.25rem] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] ${
                  hasUpdate
                    ? "bg-accent-bg text-accent-fg"
                    : "bg-surface-3 text-ink-secondary"
                }`}
              >
                {updateLabel}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              <ReadoutChip
                label="current_version"
                value={selfUpdate?.current_version ?? "—"}
              />
              <ReadoutChip label="install_mode" value={installMode} />
              <ReadoutChip
                label="latest_version"
                value={selfUpdate?.last_check?.latest_version ?? "—"}
              />
              <ReadoutChip
                label="task.status"
                value={selfUpdate?.task?.status ?? "idle"}
              />
            </dl>
            {lastCheckError ? (
              <p className="mt-2 text-[11px] leading-5 text-status-danger">
                {lastCheckError}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <ShieldCheck
              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="gab-eyebrow">INSTANCE &amp; LEGACY</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                实例信息与旧版入口
              </h2>
            </div>
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile
            label="PID"
            value={instanceInfo ? String(instanceInfo.pid) : "—"}
            hint="/api/system/instance-info"
          />
          <StatTile
            label="is_admin"
            value={instanceInfo ? String(instanceInfo.is_admin) : "—"}
            hint="管理员权限"
          />
          <StatTile
            label="running_tools_count"
            value={
              instanceInfo ? String(instanceInfo.running_tools_count) : "—"
            }
            hint="运行中工具"
          />
          <StatTile
            label="queue_running"
            value={instanceInfo ? String(instanceInfo.queue_running) : "—"}
            hint="队列状态"
          />
        </dl>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-divider pt-4">
          <p className="min-w-0 flex-1 text-xs leading-5 text-ink-muted">
            Phase 1 仅提供状态占位；完整配置 CRUD、托盘设置与自更新操作请前往旧版控制台。
          </p>
          <a
            href="/"
            className="optical-btn-tonal inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
          >
            前往旧版控制台
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </section>
    </div>
  );
}

/**
 * Phase 1 placeholder main views backed by live realtime store telemetry.
 */
export function PhasePlaceholderView({ view }: PhasePlaceholderViewProps) {
  switch (view) {
    case "dashboard":
      return <DashboardPlaceholder />;
    case "tools":
      return <ToolsPlaceholder />;
    case "webui":
      return <WebUiPlaceholder />;
    case "settings":
      return <SettingsPlaceholder />;
    default:
      return null;
  }
}

export default PhasePlaceholderView;
