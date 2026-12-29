import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { ConfirmProvider, ToastProvider } from "./components/overlay/index.js";
import { applyCjkFontTheme, getStoredCjkFontTheme } from "./lib/cjkFont.js";
import { OpticalProvider, type OpticalConfig } from "./optical/react/index.js";
import "./styles/app.css";

const OPTICAL_STORAGE_KEY = "optical-lens-config-v3";
const OPTICAL_DEFAULTS_MIGRATION_KEY = "gab_optical_balanced_migrated_v1";

const GAB_OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
  ambient: "on",
  font: "geist",
};

/**
 * One-time migration for workspaces that previously persisted the old
 * `prism: "apo", ambient: "off"` default. Preserves user's theme/font/reduced
 * choices and never overrides explicit choices made afterwards.
 */
function migrateLegacyOpticalDefaults(): void {
  try {
    if (window.localStorage.getItem(OPTICAL_DEFAULTS_MIGRATION_KEY) === "1") {
      return;
    }
    const raw = window.localStorage.getItem(OPTICAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.prism === "apo" &&
        parsed.ambient === "off"
      ) {
        window.localStorage.setItem(
          OPTICAL_STORAGE_KEY,
          JSON.stringify({ ...parsed, prism: "on", ambient: "on" }),
        );
      }
    }
    window.localStorage.setItem(OPTICAL_DEFAULTS_MIGRATION_KEY, "1");
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}

migrateLegacyOpticalDefaults();
applyCjkFontTheme(getStoredCjkFontTheme(), false);

const IS_STANDALONE_MOBILE_BUILD = import.meta.env.MODE === "mobile-app";

const MobileApp = lazy(() =>
  import("./components/mobile/MobileApp.js").then((m) => ({
    default: m.MobileApp,
  })),
);

// Bundle isolation: only the `mobile-app` Vite build references MobileAppShell
// and its `@capacitor/*` native dependencies (PC `gab/web/dist/` excludes them).
const MobileAppShell = IS_STANDALONE_MOBILE_BUILD
  ? lazy(() =>
      import("./components/mobile/MobileAppShell.js").then((m) => ({
        default: m.MobileAppShell,
      })),
    )
  : null;

function isMobilePortalRoute(pathname: string): boolean {
  return (
    pathname === "/m" ||
    pathname.startsWith("/m/") ||
    pathname === "/mobile" ||
    pathname.startsWith("/mobile/") ||
    pathname === "/next/m" ||
    pathname.startsWith("/next/m/")
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("GAB root element #root not found");
}

const mobileRoute = isMobilePortalRoute(window.location.pathname);

createRoot(rootElement).render(
  <StrictMode>
    <OpticalProvider
      defaults={GAB_OPTICAL_DEFAULTS}
      storageKey="optical-lens-config-v3"
    >
      <ToastProvider>
        <ConfirmProvider>
          {IS_STANDALONE_MOBILE_BUILD && MobileAppShell ? (
            <Suspense fallback={null}>
              <MobileAppShell />
            </Suspense>
          ) : mobileRoute ? (
            <Suspense fallback={null}>
              <MobileApp />
            </Suspense>
          ) : (
            <App />
          )}
        </ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>
  </StrictMode>,
);
