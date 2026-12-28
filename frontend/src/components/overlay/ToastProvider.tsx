import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  createToastStackController,
  type OpticalToastAction,
  type OpticalToastController,
  type OpticalToastPayload,
  type OpticalToastType,
} from "../../optical/core/optical-engine.js";

export type ToastTone = OpticalToastType;
export type ToastAction = OpticalToastAction;

export interface ToastOptions {
  title?: string;
  description?: string;
  tone?: ToastTone;
  /** Optional alias for `tone`. */
  type?: ToastTone;
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastApi {
  show: (message: string, tone?: ToastTone, durationMs?: number) => void;
  push: (options: ToastOptions) => void;
  success: (message: string, description?: string) => void;
  error: (message: string, description?: string) => void;
  warning: (message: string, description?: string) => void;
  info: (message: string, description?: string) => void;
}

let activeController: OpticalToastController | null = null;

function normalizePayload(
  messageOrOptions: string | ToastOptions,
  toneArg?: ToastTone,
  durationMsArg?: number,
): OpticalToastPayload | null {
  if (typeof messageOrOptions === "string") {
    const trimmed = messageOrOptions.trim();
    if (!trimmed) return null;
    return {
      title: trimmed,
      type: toneArg ?? "info",
      durationMs: durationMsArg,
    };
  }

  const title = (messageOrOptions.title ?? "").trim();
  const description = messageOrOptions.description?.trim() || undefined;
  const resolvedTitle = title || description || "";
  if (!resolvedTitle) return null;

  return {
    title: resolvedTitle,
    description: title ? description : undefined,
    type: messageOrOptions.tone ?? messageOrOptions.type ?? "info",
    durationMs: messageOrOptions.durationMs,
    action: messageOrOptions.action,
  };
}

function dispatchToController(
  controller: OpticalToastController | null,
  payload: OpticalToastPayload | null,
): void {
  if (!controller || !payload) return;
  controller.push(payload);
}

/**
 * Imperative toast helper backed by the mounted `<ToastProvider>` stack.
 * Safe no-op when called before mount or in non-DOM environments.
 */
export function toast(
  message: string,
  tone?: ToastTone,
  durationMs?: number,
): void;
export function toast(options: ToastOptions): void;
export function toast(
  messageOrOptions: string | ToastOptions,
  tone?: ToastTone,
  durationMs?: number,
): void {
  const payload = normalizePayload(messageOrOptions, tone, durationMs);
  dispatchToController(activeController, payload);
}

function createToastApi(getController: () => OpticalToastController | null): ToastApi {
  return {
    show: (message, tone = "info", durationMs) => {
      dispatchToController(
        getController(),
        normalizePayload(message, tone, durationMs),
      );
    },
    push: (options) => {
      dispatchToController(getController(), normalizePayload(options));
    },
    success: (message, description) => {
      dispatchToController(
        getController(),
        normalizePayload({ title: message, description, tone: "success" }),
      );
    },
    error: (message, description) => {
      dispatchToController(
        getController(),
        normalizePayload({ title: message, description, tone: "error" }),
      );
    },
    warning: (message, description) => {
      dispatchToController(
        getController(),
        normalizePayload({ title: message, description, tone: "warning" }),
      );
    },
    info: (message, description) => {
      dispatchToController(
        getController(),
        normalizePayload({ title: message, description, tone: "info" }),
      );
    },
  };
}

const FALLBACK_TOAST_API: ToastApi = createToastApi(() => activeController);
const ToastContext = createContext<ToastApi>(FALLBACK_TOAST_API);

/**
 * Mounts the upstream Optical Lens v3.0 `.optical-toast-stack` (z-index 90)
 * in a `document.body` portal outside `#optical-viewport` so toasts remain
 * sharp and interactive even when Filter L2 DOF scaling is active.
 */
export function ToastProvider({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  const stackRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<OpticalToastController | null>(null);

  useEffect(() => {
    const el = stackRef.current;
    if (!el) return;
    const controller = createToastStackController(el, {
      maxVisible: 3,
      closeLabel: "关闭通知",
      regionLabel: "系统通知",
    });
    controllerRef.current = controller;
    activeController = controller;

    return () => {
      controller.destroy();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      if (activeController === controller) {
        activeController = null;
      }
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => createToastApi(() => controllerRef.current ?? activeController),
    [],
  );

  const portalHost =
    typeof document !== "undefined"
      ? createPortal(
          <div ref={stackRef} className="optical-toast-stack" />,
          document.body,
        )
      : null;

  return (
    <ToastContext.Provider value={api}>
      {children}
      {portalHost}
    </ToastContext.Provider>
  );
}

/** Returns the shared toast API backed by `<ToastProvider>`. */
export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export default ToastProvider;
