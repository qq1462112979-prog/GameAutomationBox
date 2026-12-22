import { useState } from "react";
import {
  OpticalSegmentedControl,
  type OpticalSegmentedOption,
} from "../../optical/react/index.js";
import { AdapterCenterTab } from "./AdapterCenterTab.js";
import { GeneralSettingsTab } from "./GeneralSettingsTab.js";
import { RemotePortalTab } from "./RemotePortalTab.js";

export type SettingsTabKey = "general" | "remote" | "adapters";

export interface SettingsViewProps {
  initialTab?: SettingsTabKey;
}

const SETTINGS_TAB_OPTIONS: readonly OpticalSegmentedOption<SettingsTabKey>[] = [
  { value: "general", label: "通用与外观" },
  { value: "remote", label: "远程访问与配对" },
  { value: "adapters", label: "适配器中心" },
];

export function SettingsView({ initialTab = "general" }: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);

  return (
    <div className="space-y-4" data-testid="view-settings">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-1 p-4">
        <div className="min-w-0">
          <p className="gab-eyebrow">SETTINGS &amp; EXTENSIONS</p>
          <h1 className="mt-1 text-lg font-semibold text-ink-primary">
            系统设置与扩展中心
          </h1>
        </div>
        <OpticalSegmentedControl<SettingsTabKey>
          options={SETTINGS_TAB_OPTIONS}
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="系统设置分区切换"
        />
      </header>

      {activeTab === "general" ? (
        <GeneralSettingsTab />
      ) : activeTab === "remote" ? (
        <RemotePortalTab />
      ) : (
        <AdapterCenterTab />
      )}
    </div>
  );
}

export default SettingsView;
