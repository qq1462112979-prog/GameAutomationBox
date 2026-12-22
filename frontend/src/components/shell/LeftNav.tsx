import type { ReactNode } from "react";
import { LayoutDashboard, Monitor, Settings, Terminal } from "lucide-react";
import type { NavView, RunningToolSnapshot } from "../../api/types.js";
import { useGabStore } from "../../store/realtimeStore.js";

export interface LeftNavProps {
  activeView?: NavView;
  onNavigate?: (view: NavView) => void;
}

interface NavItemDef {
  id: NavView;
  label: string;
  icon: ReactNode;
  badge?: number;
  showUpdateDot?: boolean;
}

function NavBadge({ value, active }: { value: number; active: boolean }) {
  return (
    <span
      className={`optical-tabular ml-auto inline-flex h-5 min-w-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-1.5 font-mono text-[10px] ${
        active
          ? "bg-surface-3 text-ink-secondary"
          : "bg-surface-2 text-ink-muted"
      }`}
    >
      {value}
    </span>
  );
}

/**
 * Solid Z1 inset navigation rail (`rounded-2xl bg-surface-1 p-2.5`).
 * Collapses into a horizontal compact strip below the `lg` breakpoint.
 */
export function LeftNav({
  activeView = "dashboard",
  onNavigate,
}: LeftNavProps) {
  const { state, selfUpdate } = useGabStore();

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

  const primaryItems: NavItemDef[] = [
    {
      id: "dashboard",
      label: "任务序列",
      icon: <LayoutDashboard className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: runningTasks,
    },
    {
      id: "tools",
      label: "脚本库",
      icon: <Terminal className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: toolCount,
    },
    {
      id: "webui",
      label: "WebUI 接管",
      icon: <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />,
      badge: webServiceCount,
    },
  ];

  const renderItem = (item: NavItemDef) => {
    const active = item.id === activeView;
    return (
      <button
        key={item.id}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => onNavigate?.(item.id)}
        className={`inline-flex h-9 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer lg:w-full ${
          active
            ? "bg-surface-2 text-ink-primary"
            : "text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
        }`}
      >
        {item.icon}
        <span className="truncate">{item.label}</span>
        {item.badge !== undefined ? (
          <NavBadge value={item.badge} active={active} />
        ) : null}
        {item.showUpdateDot ? (
          <span
            className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent-fg"
            title="有可用更新"
            aria-label="有可用更新"
          />
        ) : null}
      </button>
    );
  };

  const settingsItem: NavItemDef = {
    id: "settings",
    label: "全局设置",
    icon: <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />,
    showUpdateDot: hasUpdate,
  };

  return (
    <nav
      aria-label="主导航"
      className="flex w-full shrink-0 flex-row items-center gap-1 rounded-2xl bg-surface-1 p-2 lg:sticky lg:top-[60px] lg:h-[calc(100dvh_-_72px)] lg:w-[212px] lg:flex-col lg:items-stretch lg:gap-0 lg:p-2.5"
      data-testid="gab-left-nav"
    >
      <div className="flex min-w-0 flex-1 flex-row items-center gap-1 overflow-x-auto lg:flex-none lg:flex-col lg:items-stretch lg:gap-1 lg:overflow-visible">
        {primaryItems.map(renderItem)}
      </div>
      <div className="flex shrink-0 items-center lg:mt-auto lg:pt-2">
        {renderItem(settingsItem)}
      </div>
    </nav>
  );
}

export default LeftNav;
