import { useCallback, useEffect } from "react";
import { OpticalSlideView } from "../../optical/react/index.js";
import {
  setSettingsSubTab,
  useSettingsSubTab,
  type SettingsSubTab,
} from "../../store/index.js";
import { GabTabs, PageHeader, type GabTabItem } from "../ui/index.js";
import { AdapterCenterTab } from "./AdapterCenterTab.js";
import { GeneralSettingsTab } from "./GeneralSettingsTab.js";
import { RemotePortalTab } from "./RemotePortalTab.js";

export type SettingsTabKey = SettingsSubTab;

export interface SettingsViewProps {
  initialTab?: SettingsTabKey;
}

const SETTINGS_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "general", label: "通用与外观" },
  { id: "remote", label: "远程访问与配对" },
  { id: "adapters", label: "适配器中心" },
];

const SETTINGS_TAB_ORDER: readonly SettingsTabKey[] = [
  "general",
  "remote",
  "adapters",
];

function normalizeTab(
  value: unknown,
  fallback: SettingsTabKey = "general"
): SettingsTabKey {
  return value === "general" || value === "remote" || value === "adapters"
    ? value
    : fallback;
}

/**
 * Settings workspace container synced with `uiStore.settingsSubTab`.
 * Deliberately avoids forced `key={settingsSubTab}` remounts.
 */
export function SettingsView({ initialTab }: SettingsViewProps = {}) {
  const storeSubTab = useSettingsSubTab();

  useEffect(() => {
    if (initialTab) {
      setSettingsSubTab(normalizeTab(initialTab));
    }
  }, [initialTab]);

  const activeTab: SettingsTabKey = normalizeTab(storeSubTab);

  const handleTabChange = useCallback((tab: SettingsTabKey) => {
    setSettingsSubTab(tab);
  }, []);

  return (
    <div className="space-y-4" data-testid="view-settings">
      <PageHeader
        title="系统设置"
        actions={
          <GabTabs
            items={SETTINGS_TAB_ITEMS}
            value={activeTab}
            onChange={(id) => handleTabChange(id as SettingsTabKey)}
            variant="segmented"
            ariaLabel="系统设置分区切换"
          />
        }
      />

      <OpticalSlideView
        activeKey={activeTab}
        order={SETTINGS_TAB_ORDER}
        className="min-w-0"
      >
        {activeTab === "general" ? (
          <GeneralSettingsTab />
        ) : activeTab === "remote" ? (
          <RemotePortalTab />
        ) : (
          <AdapterCenterTab />
        )}
      </OpticalSlideView>
    </div>
  );
}

export default SettingsView;
