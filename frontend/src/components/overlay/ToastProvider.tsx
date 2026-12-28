import { useMemo, type ReactElement, type ReactNode } from "react";
import {
  OpticalToastProvider,
  showOpticalToast,
  useOpticalToast,
  type OpticalToastAction,
  type OpticalToastPayload,
  type OpticalToastTone,
} from "../../optical/react/index.js";

export type ToastTone = OpticalToastTone;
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

function toPayload(options: ToastOptions): OpticalToastPayload {
  return {
    title: options.title ?? "",
    description: options.description,
    type: options.tone ?? options.type ?? "info",
    durationMs: options.durationMs,
    action: options.action,
  };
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
  if (typeof messageOrOptions === "string") {
    showOpticalToast(messageOrOptions, tone, durationMs);
  } else {
    showOpticalToast(toPayload(messageOrOptions));
  }
}

/**
 * Mounts upstream `OpticalToastProvider` (`.optical-toast-stack`, z-index 90)
 * with GAB's Chinese default accessibility labels.
 */
export function ToastProvider({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <OpticalToastProvider
      maxVisible={3}
      closeLabel="关闭通知"
      regionLabel="系统通知"
    >
      {children}
    </OpticalToastProvider>
  );
}

/** Returns the shared GAB toast API backed by `<ToastProvider>`. */
export function useToast(): ToastApi {
  const upstream = useOpticalToast();
  return useMemo<ToastApi>(
    () => ({
      show: (message, tone = "info", durationMs) => {
        upstream.show(message, tone, durationMs);
      },
      push: (options) => {
        upstream.show(toPayload(options));
      },
      success: (message, description) => {
        upstream.success(message, description);
      },
      error: (message, description) => {
        upstream.error(message, description);
      },
      warning: (message, description) => {
        upstream.warning(message, description);
      },
      info: (message, description) => {
        upstream.info(message, description);
      },
    }),
    [upstream],
  );
}

export default ToastProvider;
