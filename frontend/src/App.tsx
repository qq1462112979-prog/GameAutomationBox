import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchRemoteAuthStatus,
  fetchSystemInstanceInfo,
  type RemoteAuthStatus,
  type SystemInstanceInfo,
} from "./api/client.js";
import {
  createToastStackController,
  setViewportOverlayState,
  type OpticalToastController,
} from "./optical/core/optical-engine.js";
import {
  OpticalCollapse,
  OpticalSegmentedControl,
  OpticalSelect,
  useOpticalConfig,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
  type OpticalTheme,
} from "./optical/react/index.js";
import { useOpticalContext } from "./optical/react/OpticalProvider.js";

const THEME_OPTIONS: readonly OpticalSegmentedOption<OpticalTheme>[] = [
  { value: "oled", label: "OLED" },
  { value: "white", label: "White" },
  { value: "deep-cyan", label: "Deep Cyan" },
  { value: "eclipse-red", label: "Eclipse Red" },
];

type ExecutionMode = "preset" | "custom";

const EXECUTION_MODES: readonly OpticalSelectOption<ExecutionMode>[] = [
  { value: "preset", label: "preset · 跟随卡片预设" },
  { value: "custom", label: "custom · 步骤独立覆写" },
];

type QueueState = "running" | "queued" | "done" | "failed";

interface QueuePreviewRow {
  id: string;
  name: string;
  mode: ExecutionMode;
  status: QueueState;
  elapsed: string;
  owner: string;
}

const QUEUE_ROWS: readonly QueuePreviewRow[] = [
  { id: "q-1042", name: "每日签到 · 预设序列", mode: "preset", status: "running", elapsed: "01:24", owner: "card/01" },
  { id: "q-1043", name: "素材采集 · 步骤覆写", mode: "custom", status: "queued", elapsed: "00:00", owner: "card/02" },
  { id: "q-1041", name: "周常清理 · 预设序列", mode: "preset", status: "done", elapsed: "03:07", owner: "card/03" },
  { id: "q-1039", name: "离线巡检 · 步骤覆写", mode: "custom", status: "failed", elapsed: "00:48", owner: "card/04" },
];

const QUEUE_STATUS_META: Record<QueueState, { label: string; dot: string }> = {
  running: { label: "运行中", dot: "bg-status-info" },
  queued: { label: "排队中", dot: "bg-ink-subtle" },
  done: { label: "已完成", dot: "bg-status-success" },
  failed: { label: "异常", dot: "bg-status-danger" },
};

interface MigrationPhase {
  phase: string;
  title: string;
  state: string;
  summary: string;
  issues: readonly string[];
}

const MIGRATION_PHASES: readonly MigrationPhase[] = [
  {
    phase: "Phase 0",
    title: "Optical 基座与 4D 状态",
    state: "当前阶段",
    summary: "Vite + React 19 + Tailwind v4 脚手架；发光引擎、字体与 Anti-FOUC 同步；只读验证壳。",
    issues: ["#45", "#46", "#47"],
  },
  {
    phase: "Phase 1",
    title: "#45 字体角色与控制层级",
    state: "待迁移",
    summary: "字体角色分工、.optical-tabular 数字对齐、元数据徽章降级与动作按钮分组。",
    issues: ["#45"],
  },
  {
    phase: "Phase 2",
    title: "#46 卡片工作台与三层分离",
    state: "待迁移",
    summary: "OpticalCollapse + .optical-spatial-dock 工作台；Game / Tool / Process 职责分层。",
    issues: ["#46"],
  },
  {
    phase: "Phase 3",
    title: "#47 统一拖拽排序与亮度列表",
    state: "待迁移",
    summary: "共享拖拽排序交互模型；高密度队列接入 .optical-luma-list 单一焦点机制。",
    issues: ["#47"],
  },
];

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `${fallback} (${error.status}): ${error.message}` : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function pillClass(active: boolean): string {
  return [
    "optical-tabular inline-flex h-7 w-[4.75rem] items-center justify-center rounded-full px-2 text-xs font-medium transition-colors duration-150 cursor-pointer",
    active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal",
  ].join(" ");
}

function TelemetryReadout({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="gab-eyebrow">{label}</dt>
      <dd className="optical-tabular mt-1 truncate font-mono text-sm text-ink-primary">{value}</dd>
      {hint ? <p className="mt-0.5 truncate text-[11px] text-ink-subtle">{hint}</p> : null}
    </div>
  );
}

export default function App() {
  const { config, updateConfig, refractionMode } = useOpticalConfig();
  const opticalContext = useOpticalContext();
  const setOverlayOpen = opticalContext?.setOverlayOpen ?? setViewportOverlayState;

  const [toolCardOpen, setToolCardOpen] = useState(false);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("preset");
  const [selectedQueueId, setSelectedQueueId] = useState<string>(QUEUE_ROWS[0]?.id ?? "");
  const [dialogOpen, setDialogOpen] = useState(false);

  const toastStackRef = useRef<HTMLDivElement | null>(null);
  const toastControllerRef = useRef<OpticalToastController | null>(null);

  const [instanceInfo, setInstanceInfo] = useState<SystemInstanceInfo | null>(null);
  const [remoteAuth, setRemoteAuth] = useState<RemoteAuthStatus | null>(null);
  const [telemetryLoading, setTelemetryLoading] = useState(true);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const telemetrySeqRef = useRef(0);

  const loadTelemetry = useCallback(async () => {
    const seq = ++telemetrySeqRef.current;
    setTelemetryLoading(true);
    setTelemetryError(null);

    const [instanceResult, authResult] = await Promise.allSettled([
      fetchSystemInstanceInfo(),
      fetchRemoteAuthStatus(),
    ]);

    if (seq !== telemetrySeqRef.current) return;

    const errors: string[] = [];
    if (instanceResult.status === "fulfilled") {
      setInstanceInfo(instanceResult.value);
    } else {
      errors.push(describeError(instanceResult.reason, "实例信息不可用"));
    }
    if (authResult.status === "fulfilled") {
      setRemoteAuth(authResult.value);
    } else {
      errors.push(describeError(authResult.reason, "远程鉴权状态不可用"));
    }

    setTelemetryError(errors.length > 0 ? errors.join(" · ") : null);
    setTelemetryLoading(false);
    setLastSyncedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
  }, []);

  useEffect(() => {
    void loadTelemetry();
    return () => {
      telemetrySeqRef.current += 1;
    };
  }, [loadTelemetry]);

  useEffect(() => {
    const stack = toastStackRef.current;
    if (!stack) return;
    const controller = createToastStackController(stack, {
      closeLabel: "关闭通知",
      regionLabel: "系统通知",
    });
    toastControllerRef.current = controller;
    return () => {
      controller.destroy();
      toastControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (dialogOpen) {
      setOverlayOpen(true);
    } else {
      setOverlayOpen(false);
    }
  }, [dialogOpen, setOverlayOpen]);

  useEffect(() => {
    return () => {
      setOverlayOpen(false);
    };
  }, [setOverlayOpen]);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialogOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dialogOpen]);

  const handleThemeChange = (theme: OpticalTheme) => {
    updateConfig({ theme });
  };

  const togglePrism = () => {
    updateConfig({ prism: config.prism === "apo" ? "on" : "apo" });
  };

  const toggleAmbient = () => {
    updateConfig({ ambient: config.ambient === "on" ? "off" : "on" });
  };

  const toggleFont = () => {
    updateConfig({ font: config.font === "geist" ? "inter" : "geist" });
  };

  const pushToast = () => {
    toastControllerRef.current?.push({
      type: "success",
      title: "通知通道已验证",
      description: "createToastStackController 已挂载于 #optical-viewport 之外的顶层。",
    });
  };

  const backendHealthy = instanceInfo !== null;
  const backendDotClass = backendHealthy
    ? "bg-status-success"
    : telemetryError
      ? "bg-status-danger"
      : "bg-ink-subtle";
  const backendLabel = telemetryLoading
    ? "检测中"
    : backendHealthy
      ? "后端在线"
      : telemetryError
        ? "连接异常"
        : "后端待命";
  const authReadout = remoteAuth
    ? remoteAuth.authenticated
      ? "authenticated"
      : remoteAuth.auth_required
        ? "auth-required"
        : "unauthenticated"
    : "—";
  const authHint = remoteAuth
    ? `is_local=${String(remoteAuth.is_local)} · auth_required=${String(remoteAuth.auth_required)} · remote_enabled=${String(remoteAuth.remote_enabled)}`
    : "/api/remote/auth-status";

  return (
    <>
      <header className="optical-flat-nav">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-3 flex flex-wrap items-center gap-3">
          <div className="mr-auto flex min-w-0 items-center gap-3">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-sm bg-surface-2 font-mono text-[10px] font-semibold text-ink-primary">
              GB
            </span>
            <div className="min-w-0">
              <p className="gab-eyebrow truncate">PHASE 0 · OPTICAL LENS v3.0</p>
              <p className="mt-0.5 truncate text-xs font-medium text-ink-primary">GAB 控制台迁移基座</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <OpticalSegmentedControl
              options={THEME_OPTIONS}
              value={config.theme}
              onChange={handleThemeChange}
              ariaLabel="主题模式"
            />
            <button
              type="button"
              aria-pressed={config.prism === "apo"}
              onClick={togglePrism}
              className={pillClass(config.prism === "apo")}
              title="切换色散棱镜 / APO 单色聚光"
            >
              APO
            </button>
            <button
              type="button"
              aria-pressed={config.ambient === "on"}
              onClick={toggleAmbient}
              className={pillClass(config.ambient === "on")}
              title="切换环境光谱呼吸"
            >
              Ambient
            </button>
            <button
              type="button"
              aria-pressed={config.font === "inter"}
              onClick={toggleFont}
              className={pillClass(config.font === "inter")}
              title="切换 Geist / Inter 字体预设"
            >
              {config.font === "geist" ? "Geist" : "Inter"}
            </button>
            <a
              href="/"
              className="optical-nav-link inline-flex h-7 items-center rounded-full px-3 text-xs font-medium"
            >
              旧版控制台
            </a>
          </div>
        </div>
      </header>

      <main id="optical-viewport" className="max-w-7xl mx-auto px-4 sm:px-8 pb-16 pt-6 sm:pt-8">
        <div className="bg-surface-1 rounded-opt-xl p-3 sm:p-5 space-y-4 sm:space-y-5">
          <section className="px-2 pt-2 sm:px-3 sm:pt-3 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="gab-eyebrow">GAB · Next Console Foundation</p>
              <h1 className="optical-display-cjk mt-2 text-2xl sm:text-3xl text-ink-primary">
                Phase 0 光学基座验证台
              </h1>
              <p className="mt-2 text-sm leading-6 text-ink-secondary">
                Vercel × Optical Lens v3.0 的 4D 正交状态、无边框色调层次与可访问性原语已接入 GAB。
                当前为 Phase 0 只读验证壳，不承载业务写操作。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-3 py-1">
                <span className={`h-1.5 w-1.5 rounded-full ${backendDotClass}`} aria-hidden="true" />
                <span className="optical-tabular">{backendLabel}</span>
              </span>
              <span className="rounded-full bg-surface-2 px-3 py-1 font-mono text-[11px]">
                refract: {refractionMode}
              </span>
              <span className="rounded-full bg-surface-2 px-3 py-1 font-mono text-[11px]">
                prism: {config.prism}
              </span>
              <span className="rounded-full bg-surface-2 px-3 py-1 font-mono text-[11px]">
                ambient: {config.ambient}
              </span>
            </div>
          </section>

          <section className="bg-surface-2 rounded-opt-lg p-5" aria-labelledby="telemetry-title">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="gab-eyebrow">Live Backend Telemetry</p>
                <h2 id="telemetry-title" className="mt-1 text-base font-medium text-ink-primary">
                  实时后端遥测
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  void loadTelemetry();
                }}
                disabled={telemetryLoading}
                className="optical-btn-tonal inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${telemetryLoading ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>{telemetryLoading ? "刷新中" : "手动刷新"}</span>
              </button>
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
              <TelemetryReadout
                label="PID"
                value={instanceInfo ? String(instanceInfo.pid) : "—"}
                hint={instanceInfo?.base_dir ?? "/api/system/instance-info"}
              />
              <TelemetryReadout
                label="Running Tools"
                value={instanceInfo ? String(instanceInfo.running_tools_count) : "—"}
                hint="running_tools_count"
              />
              <TelemetryReadout
                label="Queue Running"
                value={instanceInfo ? String(instanceInfo.queue_running) : "—"}
                hint="queue_running"
              />
              <TelemetryReadout
                label="Admin"
                value={instanceInfo ? String(instanceInfo.is_admin) : "—"}
                hint="is_admin"
              />
              <TelemetryReadout label="Auth / Remote" value={authReadout} hint={authHint} />
              <TelemetryReadout
                label="Last Sync"
                value={lastSyncedAt ?? "—"}
                hint={telemetryError ? "最近一次拉取存在错误" : "/api/remote/auth-status"}
              />
            </dl>

            {telemetryError ? (
              <p className="mt-3 text-xs text-status-danger" role="status">
                {telemetryError}
              </p>
            ) : null}
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="bg-surface-2 rounded-opt-lg p-5" aria-labelledby="workbench-collapse-title">
              <p className="gab-eyebrow">Card 01 · OpticalCollapse</p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="workbench-collapse-title" className="text-base font-medium text-ink-primary">
                    折叠即摘要，展开即工作台
                  </h2>
                  <p className="mt-1 text-xs leading-5 text-ink-muted">
                    子内容自带 pt-4 间距，折叠容器零 gap，展开不推挤兄弟卡片。
                  </p>
                </div>
                <button
                  type="button"
                  aria-expanded={toolCardOpen}
                  aria-label="切换工具卡片详情"
                  onClick={() => setToolCardOpen((prev) => !prev)}
                  className="optical-btn-tonal inline-flex h-8 w-16 shrink-0 items-center justify-center rounded-full text-xs font-medium"
                >
                  <span className="optical-tabular">{toolCardOpen ? "收起" : "展开"}</span>
                </button>
              </div>

              <OpticalCollapse open={toolCardOpen}>
                <div className="pt-4" data-testid="tool-card-detail">
                  <div className="rounded-opt-md bg-surface-3 p-4">
                    <p className="font-mono text-[11px] text-ink-muted">card/01 · demo tool card</p>
                    <p className="mt-1.5 text-xs leading-5 text-ink-secondary">
                      执行模式由 <code className="font-mono text-ink-primary">OpticalSelect</code> 承载，
                      不使用原生 select；详情完全由子层 pt-4 控制间距。
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs text-ink-muted">执行模式</span>
                      <OpticalSelect
                        options={EXECUTION_MODES}
                        value={executionMode}
                        onChange={setExecutionMode}
                        ariaLabel="执行模式"
                        size="sm"
                        variant="field"
                        align="right"
                      />
                    </div>
                    <p className="mt-3 text-[11px] leading-5 text-ink-subtle">
                      当前预览：
                      {executionMode === "preset"
                        ? "同步跟随卡片启动参数与序列预设"
                        : "步骤级独立覆写，显式空参不回退"}
                    </p>
                  </div>
                </div>
              </OpticalCollapse>
            </section>

            <section className="bg-surface-2 rounded-opt-lg p-5" aria-labelledby="workbench-luma-title">
              <p className="gab-eyebrow">Card 02 · .optical-luma-list</p>
              <h2 id="workbench-luma-title" className="mt-1 text-base font-medium text-ink-primary">
                高密度队列预览
              </h2>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                #45 字体角色 + 表格数字；#47 单一焦点机制：仅亮度列表，不叠加棱镜或模糊。
              </p>

              <div className="mt-4">
                <div className="optical-luma-list space-y-0.5" role="listbox" aria-label="队列预览">
                  {QUEUE_ROWS.map((row) => {
                    const statusMeta = QUEUE_STATUS_META[row.status];
                    const selected = row.id === selectedQueueId;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-selected={selected ? "true" : "false"}
                        onClick={() => setSelectedQueueId(row.id)}
                        className="optical-luma-item flex w-full items-center gap-2.5 rounded-opt-sm px-2.5 py-2 text-left cursor-pointer"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dot}`}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium text-ink-primary">
                            {row.name}
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-subtle">
                            {row.id} · {row.owner} · {row.mode}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="optical-tabular block font-mono text-[11px] text-ink-secondary">
                            {row.elapsed}
                          </span>
                          <span className="mt-0.5 block text-[10px] text-ink-subtle">
                            {statusMeta.label}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            <section className="bg-surface-2 rounded-opt-lg p-5" aria-labelledby="workbench-overlay-title">
              <p className="gab-eyebrow">Card 03 · Overlay &amp; Notification</p>
              <h2 id="workbench-overlay-title" className="mt-1 text-base font-medium text-ink-primary">
                叠层与通知验证
              </h2>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                Toast 挂载于 #optical-viewport 之外顶层；确认弹窗打开时对导航与视口施加 inert 隔离。
              </p>

              <div className="mt-4 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={pushToast}
                  className="optical-btn-tonal inline-flex h-9 w-full items-center justify-center rounded-full px-4 text-xs font-medium"
                >
                  推送通知 Toast
                </button>
                <button
                  type="button"
                  onClick={() => setDialogOpen(true)}
                  className="optical-btn-primary inline-flex h-9 w-full items-center justify-center rounded-full px-4 text-xs font-medium"
                >
                  打开确认弹窗
                </button>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3 text-[11px]">
                <div className="rounded-opt-md bg-surface-3 px-3 py-2">
                  <dt className="text-ink-subtle">Toast 图层</dt>
                  <dd className="optical-tabular mt-0.5 font-mono text-ink-secondary">top · Z6</dd>
                </div>
                <div className="rounded-opt-md bg-surface-3 px-3 py-2">
                  <dt className="text-ink-subtle">Overlay 状态</dt>
                  <dd className="optical-tabular mt-0.5 font-mono text-ink-secondary">
                    {dialogOpen ? "inert on" : "idle"}
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          <section className="bg-surface-2 rounded-opt-lg p-5" aria-labelledby="migration-title">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="gab-eyebrow">Phase 0–3 · Consolidation Map</p>
                <h2 id="migration-title" className="mt-1 text-base font-medium text-ink-primary">
                  迁移清单与冻结 Issue 映射
                </h2>
              </div>
              <span className="rounded-full bg-accent-bg px-3 py-1 text-[11px] font-medium text-accent-fg">
                #45 · #46 · #47
              </span>
            </div>

            <ol className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              {MIGRATION_PHASES.map((item) => (
                <li key={item.phase} className="rounded-opt-md bg-surface-3 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="gab-eyebrow">{item.phase}</span>
                    <span className="text-[10px] text-ink-subtle">{item.state}</span>
                  </div>
                  <h3 className="mt-2 text-xs font-medium text-ink-primary">{item.title}</h3>
                  <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">{item.summary}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {item.issues.map((issue) => (
                      <span
                        key={issue}
                        className="optical-tabular rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-secondary"
                      >
                        {issue}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ol>

            <p className="mt-4 text-[11px] leading-5 text-ink-subtle">
              CSS 红线复核：Zero-CLS scrollbar-gutter: stable；Backdrop Root 容器保持 opacity: 1；
              .optical-popover 仅过渡 opacity / transform，禁止 transition-all。
            </p>
          </section>
        </div>
      </main>

      <div ref={toastStackRef} className="optical-toast-stack" />

      <div
        className="optical-backdrop optical-backdrop-frosted"
        data-open={dialogOpen ? "true" : "false"}
        aria-hidden="true"
        onClick={() => setDialogOpen(false)}
      />
      <div className="optical-dialog-layer" data-open={dialogOpen ? "true" : "false"}>
        <div
          className="optical-dialog optical-liquid-glass optical-dialog-frosted w-full max-w-[420px] rounded-opt-lg"
          data-open={dialogOpen ? "true" : "false"}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          aria-describedby="confirm-dialog-desc"
        >
          <div className="optical-dialog-surface p-5">
            <p className="gab-eyebrow">Overlay Contract</p>
            <h2 id="confirm-dialog-title" className="mt-1 text-base font-medium text-ink-primary">
              确认关闭叠层验证？
            </h2>
            <p id="confirm-dialog-desc" className="mt-2 text-xs leading-5 text-ink-secondary">
              弹窗打开期间，导航与 #optical-viewport 已通过 setOverlayOpen(true) 进入 inert 状态；
              关闭后自动恢复可交互。
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                className="optical-btn-tonal inline-flex h-8 items-center rounded-full px-3.5 text-xs font-medium"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                className="optical-btn-primary inline-flex h-8 items-center rounded-full px-3.5 text-xs font-medium"
              >
                确认关闭
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
