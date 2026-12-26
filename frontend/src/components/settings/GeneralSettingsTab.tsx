import { useCallback, useEffect, useState } from "react";
import { getTrayStatus } from "../../api/client.js";
import type {
  BootAutostartStatus,
  TrayStatus,
  TrayStatusResponse,
} from "../../api/types.js";
import { useRuntimeSelector } from "../../store/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { AppearanceSection } from "./AppearanceSection.js";
import { BackendControlSection } from "./BackendControlSection.js";
import { PreferencesSection } from "./PreferencesSection.js";
import { SelfUpdateSection } from "./SelfUpdateSection.js";

/**
 * General settings orchestrator composing the 4 dedicated sections:
 * Appearance (4D Optical Lens controls), Preferences, Backend Control, and Self-Update.
 */
export function GeneralSettingsTab() {
  const runtimeTrayStatus = useRuntimeSelector((s) => s.trayStatus);
  const [trayStatus, setTrayStatus] = useState<TrayStatus | null>(null);
  const [autostartStatus, setAutostartStatus] =
    useState<BootAutostartStatus | null>(null);
  const [trayError, setTrayError] = useState<string | null>(null);

  const refreshTrayStatus = useCallback(async () => {
    try {
      const res: TrayStatusResponse = await getTrayStatus();
      if (res?.tray) {
        setTrayStatus(res.tray);
      } else if (res && typeof res.active === "boolean") {
        setTrayStatus({
          supported: Boolean(res.supported),
          active: res.active,
          state: res.state,
          tooltip: res.tooltip,
          is_admin: res.is_admin,
        });
      }
      if (res?.autostart) {
        setAutostartStatus(res.autostart);
      }
      setTrayError(null);
    } catch (error) {
      setTrayError(describeError(error, "无法读取托盘状态"));
    }
  }, []);

  useEffect(() => {
    void refreshTrayStatus();
  }, [refreshTrayStatus]);

  const effectiveTrayStatus = trayStatus ?? runtimeTrayStatus ?? null;

  return (
    <div className="space-y-8" data-testid="general-settings-tab">
      <AppearanceSection />
      <PreferencesSection
        trayStatus={effectiveTrayStatus}
        autostartStatus={autostartStatus}
        trayError={trayError}
        onRefreshTrayStatus={refreshTrayStatus}
      />
      <BackendControlSection
        trayStatus={effectiveTrayStatus}
        onRefreshTrayStatus={refreshTrayStatus}
      />
      <SelfUpdateSection />
    </div>
  );
}

export default GeneralSettingsTab;
