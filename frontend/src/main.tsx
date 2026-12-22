import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { OpticalProvider, type OpticalConfig } from "./optical/react/index.js";
import "./styles/app.css";

const GAB_OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
  ambient: "off",
  font: "geist",
};

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("GAB root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <OpticalProvider defaults={GAB_OPTICAL_DEFAULTS} storageKey="optical-lens-config-v3">
      <App />
    </OpticalProvider>
  </StrictMode>
);
