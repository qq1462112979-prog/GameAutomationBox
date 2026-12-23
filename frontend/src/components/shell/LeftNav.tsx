import type { ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  Monitor,
  Settings,
  Terminal,
} from "lucide-react";
import type { NavView, RunningToolSnapshot } from "../../api/types.js";
import {
  STORAGE_SIDEBAR_COLLAPSED,
  usePersistedBoolean,
} from "../../lib/uiMemory.js";
import { useGabStore } from "../../store/realtimeStore.js";

export interface LeftNavProps {
  activeView?: NavView;
  onNavigate?: (view: NavView) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface NavItemDef {
  id: NavView;
  label: string;
  tooltip: string;
  icon: ReactNode;
  badge?: number;
  showUpdateDot?: boolean;
  showDiscoveryDot?: boolean;
}

const COLLAPSE_MOTION_CLASS =
  "gab-collapse-label transition-[max-width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

function NavBadge({ value, active }: { value: number; active: boolean }) {
  return (
    <span
      className={`gab-badge ${active ? "gab-badge-blue" : "gab-badge-gray"} optical-tabular min-w-[22px] shrink-0 justify-center font-mono tabular-nums`}
    >
      {value}
    </span>
  );
}

/**
 * Full-height flush collapsible sidebar (`204px` expanded <-> `60px` icon-only).
 * Collapse state persists through `STORAGE_SIDEBAR_COLLAPSED`.
 */
export function LeftNav({
  activeView,
  onNavigate,
  collapsed: collapsedProp,
  onToggleCollapse,
}: LeftNavProps) {
  const store = useGabStore();
  const { state, selfUpdate, localDiscoveryCount } = store;
  const [persistedCollapsed, setPersistedCollapsed] = usePersistedBoolean(
    STORAGE_SIDEBAR_COLLAPSED,
    false
  );

  const resolvedActiveView = activeView ?? store.activeView;
  const handleNavigate = onNavigate ?? store.setActiveView;
  const collapsed = collapsedProp ?? persistedCollapsed;

  const runningMap: Record<string, RunningToolSnapshot> =
    state.running_tools ?? ({} as Record<string, RunningToolSnapshot>);
  const runningTools = Object.values(runningMap);
  const runningTasks = runningTools.filter(
    (item) => item.run_kind !== "service"
  ).length;
  const toolCount = state.config?.tools?.length ?? 0;
  const webServiceCount = runningTools.filter(
    (item) => typeof item.web_port === "number" && item.web_port > 0
  ).length;
  const hasUpdate = Boolean(selfUpdate?.last_check?.has_update);

  const handleToggleCollapse = () => {
    if (onToggleCollapse) {
      onToggleCollapse();
      return;
    }
    setPersistedCollapsed((prev) => !prev);
  };

  const primaryItems: NavItemDef[] = [
    {
      id: "dashboard",
      label: "任务序列",
      tooltip: "任务序列与定时",
      icon: <LayoutDashboard className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: runningTasks,
    },
    {
      id: "tools",
      label: "脚本库",
      tooltip: "脚本库管理",
      icon: <Terminal className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: toolCount,
      showDiscoveryDot: localDiscoveryCount > 0,
    },
    {
      id: "webui",
      label: "WebUI 接管",
      tooltip: "WebUI 内嵌窗口",
      icon: <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: webServiceCount,
    },
  ];

  const renderItem = (item: NavItemDef) => {
    const active = item.id === resolvedActiveView;
    const hasBadge = item.badge !== undefined;
    const badgeValue = item.badge ?? 0;
    const commonProps = {
      type: "button" as const,
      id: item.id === "tools" ? "navToolsDiscoveryButton" : undefined,
      "aria-current": active ? ("page" as const) : undefined,
      "aria-label": collapsed ? item.label : undefined,
      title: item.tooltip,
      onClick: () => handleNavigate(item.id),
    };

    if (collapsed) {
      return (
        <button
          key={item.id}
          {...commonProps}
          className={`group relative mx-auto flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors duration-150 ${
            active
              ? "border-[var(--gab-primary-border)] bg-[var(--gab-primary-soft)] text-[#93c5fd]"
              : "border-transparent text-ink-secondary hover:bg-surface-3/60 hover:text-ink-primary"
          }`}
        >
          <span
            className={`relative inline-flex h-4 w-4 shrink-0 items-center justify-center ${
              active ? "text-[#93c5fd]" : "text-ink-muted group-hover:text-ink-primary"
            }`}
          >
            {item.icon}
            {item.showDiscoveryDot ? (
              <span
                id="navToolsDiscoveryDot"
                className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-status-info ring-2 ring-surface-1 motion-safe:animate-pulse"
                title={`本地 tools/ 目录发现 ${localDiscoveryCount} 个未纳管脚本`}
                aria-hidden="true"
              />
            ) : null}
            {!item.showDiscoveryDot && hasBadge && badgeValue > 0 ? (
              <span className="optical-tabular absolute -right-2.5 -top-2 inline-flex h-4 min-w-[18px] items-center justify-center rounded-md bg-surface-3 px-1 font-mono text-xs leading-none text-ink-secondary">
                {badgeValue > 99 ? "99+" : badgeValue}
              </span>
            ) : null}
            {item.showUpdateDot ? (
              <span
                className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-accent-fg ring-2 ring-surface-1"
                title="有可用更新"
                aria-label="有可用更新"
              />
            ) : null}
          </span>
        </button>
      );
    }

    return (
      <button
        key={item.id}
        {...commonProps}
        className={`group relative flex w-full min-w-0 shrink-0 cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-lg border px-3 py-2 text-[13px] transition-colors duration-150 ${
          active
            ? "border-[var(--gab-primary-border)] bg-[var(--gab-primary-soft)] font-semibold text-[#93c5fd]"
            : "border-transparent font-medium text-ink-secondary hover:bg-surface-3/60 hover:text-ink-primary"
        }`}
      >
        <span
          className={`relative inline-flex h-4 w-4 shrink-0 items-center justify-center ${
            active ? "text-[#93c5fd]" : "text-ink-muted group-hover:text-ink-primary"
          }`}
        >
          {item.icon}
        </span>
        <span className="min-w-0 truncate overflow-hidden whitespace-nowrap">
          {item.label}
        </span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
          {item.showDiscoveryDot ? (
            <span
              id="navToolsDiscoveryDot"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info motion-safe:animate-pulse"
              title={`本地 tools/ 目录发现 ${localDiscoveryCount} 个未纳管脚本`}
              aria-label="本地发现未纳管脚本"
            />
          ) : null}
          {hasBadge ? <NavBadge value={badgeValue} active={active} /> : null}
          {item.showUpdateDot ? (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-fg"
              title="有可用更新"
              aria-label="有可用更新"
            />
          ) : null}
        </span>
      </button>
    );
  };
  const settingsItem: NavItemDef = {
    id: "settings",
    label: "全局设置",
    tooltip: "全局设置",
    icon: <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />,
    showUpdateDot: hasUpdate,
  };

  return (
    <nav
      aria-label="主导航"
      data-testid="gab-left-nav"
      data-collapsed={collapsed ? "true" : "false"}
      className={`gab-sidebar sticky top-12 flex h-[calc(100dvh_-_3rem)] shrink-0 flex-col overflow-hidden border-r border-divider bg-surface-1 py-3 transition-[width,padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        collapsed ? "w-[60px] px-1.5" : "w-[204px] px-2.5"
      }`}
    >
      <div
        className={`flex min-h-7 shrink-0 items-center pb-2 ${
          collapsed ? "justify-center" : "justify-between px-1"
        }`}
      >
        <span
          className={`min-w-0 overflow-hidden whitespace-nowrap text-xs font-medium text-ink-muted ${COLLAPSE_MOTION_CLASS} ${
            collapsed ? "max-w-0 opacity-0" : "max-w-[72px] opacity-100"
          }`}
          aria-hidden={collapsed || undefined}
        >
          工作台
        </span>
        <button
          type="button"
          aria-label={collapsed ? "展开侧边栏" : "折叠侧边栏"}
          aria-expanded={!collapsed}
          title={collapsed ? "展开左侧导航" : "折叠左侧导航"}
          onClick={handleToggleCollapse}
          className={`optical-btn-ghost inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors duration-150 ${
            collapsed ? "flex" : ""
          }`}
        >
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden">
        {primaryItems.map(renderItem)}
      </div>

      <div className="my-2 h-px shrink-0 bg-divider" />
      <div className="shrink-0">{renderItem(settingsItem)}</div>
    </nav>
  );
}

export default LeftNav;
