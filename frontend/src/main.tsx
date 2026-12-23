import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { OpticalProvider, type OpticalConfig } from "./optical/react/index.js";
import { GabRealtimeProvider } from "./store/realtimeStore.js";
import "./styles/app.css";

const GAB_OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

const MobileApp = lazy(() =>
  import("./components/mobile/MobileApp.js").then((m) => ({ default: m.MobileApp }))
);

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
    <OpticalProvider defaults={GAB_OPTICAL_DEFAULTS} storageKey="optical-lens-config-v3">
      <GabRealtimeProvider>
        {mobileRoute ? (
          <Suspense fallback={null}>
            <MobileApp />
          </Suspense>
        ) : (
          <App />
        )}
      </GabRealtimeProvider>
    </OpticalProvider>
  </StrictMode>
);
