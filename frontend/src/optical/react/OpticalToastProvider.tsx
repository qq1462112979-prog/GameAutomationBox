'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  createToastStackController,
  type OpticalToastAction,
  type OpticalToastController,
  type OpticalToastPayload,
  type OpticalToastType,
} from '../core/optical-engine.js';

export type OpticalToastTone = OpticalToastType;

export interface OpticalToastShowOptions {
  description?: string;
  type?: OpticalToastType;
  /** Optional alias for `type`. */
  tone?: OpticalToastType;
  durationMs?: number;
  action?: OpticalToastAction;
}

export interface OpticalToastMethodOptions {
  description?: string;
  durationMs?: number;
  action?: OpticalToastAction;
}

export interface OpticalToastApi {
  show: (
    messageOrPayload: string | OpticalToastPayload,
    typeOrOptions?: OpticalToastType | OpticalToastShowOptions,
    durationMs?: number
  ) => number | null;
  success: (
    message: string,
    descriptionOrOptions?: string | OpticalToastMethodOptions
  ) => number | null;
  info: (
    message: string,
    descriptionOrOptions?: string | OpticalToastMethodOptions
  ) => number | null;
  warning: (
    message: string,
    descriptionOrOptions?: string | OpticalToastMethodOptions
  ) => number | null;
  error: (
    message: string,
    descriptionOrOptions?: string | OpticalToastMethodOptions
  ) => number | null;
  /** Dismiss one toast by id, or clear all toasts when omitted. */
  dismiss: (id?: number) => void;
}

export interface OpticalToastProviderProps {
  children: ReactNode;
  maxVisible?: number;
  closeLabel?: string;
  regionLabel?: string;
}

let activeController: OpticalToastController | null = null;

function normalizePayload(
  messageOrPayload: string | OpticalToastPayload,
  typeOrOptions?: OpticalToastType | OpticalToastShowOptions,
  durationMs?: number
): OpticalToastPayload | null {
  if (typeof messageOrPayload === 'string') {
    const title = messageOrPayload.trim();
    if (!title) return null;
    if (typeof typeOrOptions === 'string' || typeOrOptions === undefined) {
      return {
        title,
        type: typeOrOptions ?? 'info',
        durationMs,
      };
    }
    const description = typeOrOptions.description?.trim() || undefined;
    return {
      title,
      description,
      type: typeOrOptions.type ?? typeOrOptions.tone ?? 'info',
      durationMs: typeOrOptions.durationMs ?? durationMs,
      action: typeOrOptions.action,
    };
  }

  const title = (messageOrPayload.title ?? '').trim();
  const description = messageOrPayload.description?.trim() || undefined;
  const resolvedTitle = title || description || '';
  if (!resolvedTitle) return null;

  return {
    ...messageOrPayload,
    title: resolvedTitle,
    description: title ? description : undefined,
    type: messageOrPayload.type ?? 'info',
  };
}

function pushToController(
  controller: OpticalToastController | null,
  payload: OpticalToastPayload | null
): number | null {
  if (!controller || !payload) return null;
  return controller.push(payload);
}

function buildTonePayload(
  type: OpticalToastType,
  message: string,
  descriptionOrOptions?: string | OpticalToastMethodOptions
): OpticalToastPayload | null {
  const options =
    typeof descriptionOrOptions === 'string'
      ? { description: descriptionOrOptions }
      : descriptionOrOptions;
  return normalizePayload({
    title: message,
    description: options?.description,
    type,
    durationMs: options?.durationMs,
    action: options?.action,
  });
}

function createToastApi(
  getController: () => OpticalToastController | null
): OpticalToastApi {
  return {
    show: (messageOrPayload, typeOrOptions, durationMs) =>
      pushToController(
        getController(),
        normalizePayload(messageOrPayload, typeOrOptions, durationMs)
      ),
    success: (message, descriptionOrOptions) =>
      pushToController(
        getController(),
        buildTonePayload('success', message, descriptionOrOptions)
      ),
    info: (message, descriptionOrOptions) =>
      pushToController(
        getController(),
        buildTonePayload('info', message, descriptionOrOptions)
      ),
    warning: (message, descriptionOrOptions) =>
      pushToController(
        getController(),
        buildTonePayload('warning', message, descriptionOrOptions)
      ),
    error: (message, descriptionOrOptions) =>
      pushToController(
        getController(),
        buildTonePayload('error', message, descriptionOrOptions)
      ),
    dismiss: (id) => {
      const controller = getController();
      if (!controller) return;
      if (typeof id === 'number') controller.dismiss(id);
      else controller.clear();
    },
  };
}

/**
 * Imperative toast helper backed by the mounted `<OpticalToastProvider>` stack.
 * Safe no-op when called before mount or in non-DOM environments.
 */
export function showOpticalToast(
  messageOrPayload: string | OpticalToastPayload,
  typeOrOptions?: OpticalToastType | OpticalToastShowOptions,
  durationMs?: number
): number | null {
  return pushToController(
    activeController,
    normalizePayload(messageOrPayload, typeOrOptions, durationMs)
  );
}

const FALLBACK_TOAST_API: OpticalToastApi = createToastApi(() => activeController);
const ToastContext = createContext<OpticalToastApi>(FALLBACK_TOAST_API);

/**
 * Mounts the upstream `.optical-toast-stack` (z-index 90) in a `document.body`
 * portal outside `#optical-viewport` so toasts remain sharp and interactive even
 * while drawers, modals, or backdrop DOF scaling are active.
 */
export function OpticalToastProvider({
  children,
  maxVisible = 3,
  closeLabel = 'Close notification',
  regionLabel = 'Notifications',
}: OpticalToastProviderProps) {
  const [portalReady, setPortalReady] = useState(false);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<OpticalToastController | null>(null);

  useEffect(() => {
    setPortalReady(true);
  }, []);

  useEffect(() => {
    if (!portalReady) return;
    const el = stackRef.current;
    if (!el) return;

    const controller = createToastStackController(el, {
      maxVisible,
      closeLabel,
      regionLabel,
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
  }, [portalReady, maxVisible, closeLabel, regionLabel]);

  const api = useMemo<OpticalToastApi>(
    () => createToastApi(() => controllerRef.current ?? activeController),
    []
  );

  const portalHost =
    portalReady && typeof document !== 'undefined'
      ? createPortal(
          <div ref={stackRef} className="optical-toast-stack" />,
          document.body
        )
      : null;

  return (
    <ToastContext.Provider value={api}>
      {children}
      {portalHost}
    </ToastContext.Provider>
  );
}

/** Returns the shared toast API backed by `<OpticalToastProvider>`. */
export function useOpticalToast(): OpticalToastApi {
  return useContext(ToastContext);
}

export default OpticalToastProvider;
