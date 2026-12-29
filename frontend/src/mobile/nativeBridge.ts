/**
 * Capacitor native bridge wrappers for the standalone GAB Android Remote App.
 * Every plugin call is guarded by `Capacitor.isNativePlatform()` and try/catch
 * so jsdom tests, browsers and PWA previews stay completely safe.
 */
import { App } from "@capacitor/app";
import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerAndroidScanningLibrary,
  CapacitorBarcodeScannerTypeHint,
} from "@capacitor/barcode-scanner";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { Device } from "@capacitor/device";
import { Network } from "@capacitor/network";
import { Preferences } from "@capacitor/preferences";
import { StatusBar, Style } from "@capacitor/status-bar";

export interface MobileClientMeta {
  clientType: string;
  deviceName: string;
  appVersion: string;
}

export interface NativeNetworkStatus {
  connected: boolean;
  connectionType: string;
}

export interface NativeBackButtonEvent {
  canGoBack: boolean;
}

export interface NativeLifecycleHandlers {
  onResume?: () => void;
  onPause?: () => void;
  onNetworkChange?: (status: NativeNetworkStatus) => void;
  onBackButton?: (event: NativeBackButtonEvent) => void;
}

const memoryFallback = new Map<string, string>();

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroidApp(): boolean {
  if (!isNative()) return false;
  try {
    return Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

/** True inside the native Android shell or the dedicated `mobile-app` Vite build. */
export function isStandaloneMobileMode(): boolean {
  if (isNativeAndroidApp()) return true;
  try {
    if (import.meta.env.MODE === "mobile-app") return true;
  } catch {
    // import.meta.env unavailable in some test transforms
  }
  if (typeof window !== "undefined") {
    const flag = (window as unknown as { __GAB_MOBILE_APP__?: unknown })
      .__GAB_MOBILE_APP__;
    if (flag === true || flag === "1") return true;
  }
  return false;
}

export async function storageGet(key: string): Promise<string | null> {
  const cleanKey = (key || "").trim();
  if (!cleanKey) return null;
  if (isNative()) {
    try {
      const res = await Preferences.get({ key: cleanKey });
      if (res.value !== null && res.value !== undefined) return res.value;
    } catch {
      // Fall through to WebView localStorage / memory fallback.
    }
  }
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(cleanKey);
      if (stored !== null) return stored;
    } catch {
      // Storage unavailable.
    }
  }
  return memoryFallback.has(cleanKey) ? memoryFallback.get(cleanKey) ?? null : null;
}

export async function storageSet(key: string, value: string): Promise<void> {
  const cleanKey = (key || "").trim();
  if (!cleanKey) return;
  if (isNative()) {
    try {
      await Preferences.set({ key: cleanKey, value });
      memoryFallback.set(cleanKey, value);
      return;
    } catch {
      // Fall through to localStorage / memory fallback.
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(cleanKey, value);
      memoryFallback.set(cleanKey, value);
      return;
    } catch {
      // Storage quota / privacy mode.
    }
  }
  memoryFallback.set(cleanKey, value);
}

export async function storageRemove(key: string): Promise<void> {
  const cleanKey = (key || "").trim();
  if (!cleanKey) return;
  if (isNative()) {
    try {
      await Preferences.remove({ key: cleanKey });
    } catch {
      // Ignore native preference failure and continue clearing fallbacks.
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(cleanKey);
    } catch {
      // Ignore storage failure.
    }
  }
  memoryFallback.delete(cleanKey);
}

export async function getMobileClientMeta(): Promise<MobileClientMeta> {
  if (isNative()) {
    try {
      const info = await Device.getInfo();
      let appVersion = "";
      try {
        const appInfo = await App.getInfo();
        appVersion = (appInfo.version || appInfo.build || "").trim();
      } catch {
        appVersion = "";
      }
      const deviceName =
        (info.name || "").trim() ||
        [info.manufacturer, info.model].filter(Boolean).join(" ").trim() ||
        "Android 设备";
      return {
        clientType: "android_app",
        deviceName: deviceName.slice(0, 64),
        appVersion,
      };
    } catch {
      // Fall through to browser-safe metadata.
    }
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const isAndroidUa = /Android/i.test(ua);
  const standalone = isStandaloneMobileMode();
  return {
    clientType: standalone ? "android_app" : "mobile_pwa",
    deviceName: isAndroidUa
      ? "Android 移动端"
      : standalone
        ? "GAB Mobile"
        : "移动端浏览器",
    appVersion: "",
  };
}

/**
 * Scans a QR code using the ZXing offline Android backend (no Google Play
 * Services / MLKit dependency). Returns the raw string or null when cancelled
 * or unavailable.
 */
export async function scanQrCode(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const result = await CapacitorBarcodeScanner.scanBarcode({
      hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
      scanInstructions: "请将 GAB 配对二维码置于取景框内",
      scanButton: false,
      scanText: "扫码配对",
      android: {
        scanningLibrary: CapacitorBarcodeScannerAndroidScanningLibrary.ZXING,
      },
    });
    const raw = typeof result?.ScanResult === "string" ? result.ScanResult.trim() : "";
    return raw || null;
  } catch {
    return null;
  }
}

/** Minimizes the Android app to the home screen (no-op on web/desktop). */
export async function minimizeNativeApp(): Promise<boolean> {
  if (!isNative()) return false;
  try {
    await App.minimizeApp();
    return true;
  } catch {
    return false;
  }
}

/** Subscribes to native app lifecycle / network / hardware back button events. */
export function subscribeNativeLifecycle(
  handlers: NativeLifecycleHandlers,
): () => void {
  if (!isNative()) return () => undefined;

  const handles: PluginListenerHandle[] = [];
  let disposed = false;

  const register = async (
    subscribe: () => Promise<PluginListenerHandle>,
  ): Promise<void> => {
    try {
      const handle = await subscribe();
      if (disposed) {
        void handle.remove().catch(() => undefined);
      } else {
        handles.push(handle);
      }
    } catch {
      // Plugin listener unavailable on this platform.
    }
  };

  if (handlers.onResume) {
    const cb = handlers.onResume;
    void register(() => App.addListener("resume", () => cb()));
  }
  if (handlers.onPause) {
    const cb = handlers.onPause;
    void register(() => App.addListener("pause", () => cb()));
  }
  if (handlers.onNetworkChange) {
    const cb = handlers.onNetworkChange;
    void register(() =>
      Network.addListener("networkStatusChange", (status) => {
        cb({
          connected: Boolean(status.connected),
          connectionType: String(status.connectionType || "unknown"),
        });
      }),
    );
  }
  if (handlers.onBackButton) {
    const cb = handlers.onBackButton;
    void register(() =>
      App.addListener("backButton", (event) => {
        cb({ canGoBack: Boolean(event.canGoBack) });
      }),
    );
  }

  return () => {
    disposed = true;
    for (const handle of handles.splice(0)) {
      void handle.remove().catch(() => undefined);
    }
  };
}

/** Syncs Android status bar icon style with the active Optical theme. */
export async function syncNativeStatusBar(theme: string): Promise<void> {
  if (!isNative()) return;
  const normalized = (theme || "").trim().toLowerCase();
  const lightBackground =
    normalized === "white" || normalized === "light" || normalized === "default";
  try {
    await StatusBar.setStyle({
      style: lightBackground ? Style.Light : Style.Dark,
    });
  } catch {
    // StatusBar plugin not implemented in web preview.
  }
}
