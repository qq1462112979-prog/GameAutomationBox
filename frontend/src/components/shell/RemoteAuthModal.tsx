import { useEffect, useId, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Lock } from "lucide-react";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore } from "../../store/realtimeStore.js";

/**
 * Blocking frosted remote-access PIN dialog shown whenever `authLocked` is true.
 * Rendered as a body portal sibling pair (frosted backdrop + frosted glass dialog)
 * and locks the main viewport via `setOverlayOpen`.
 */
export function RemoteAuthModal() {
  const { authLocked, unlockWithPin } = useGabStore();
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;

  const titleId = useId();
  const descId = useId();
  const pinId = useId();

  const [pin, setPin] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authLocked) return;
    setPin("");
    setError(null);
    setBusy(false);
  }, [authLocked]);

  useEffect(() => {
    if (!authLocked) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [authLocked, setOverlayOpen]);

  if (!authLocked) return null;
  if (typeof document === "undefined") return null;

  const submitPin = async () => {
    if (busy) return;
    const trimmed = pin.trim();
    if (!trimmed) {
      setError("请输入访问口令");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await unlockWithPin(trimmed, remember);
    if (!result.success) {
      setError(result.error || "口令验证失败");
      setPin("");
      setBusy(false);
      return;
    }
    setPin("");
    setBusy(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPin();
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted"
        data-open="true"
        aria-hidden="true"
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          className="optical-dialog optical-liquid-glass optical-dialog-frosted w-full max-w-[400px] rounded-opt-lg"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
        >
          <div className="optical-dialog-surface p-5">
            <div className="flex gap-3.5">
              <span
                className="w-[2px] shrink-0 self-stretch rounded-full bg-status-info"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="gab-eyebrow">REMOTE ACCESS · 远程访问保护</p>
                <div className="mt-1 flex items-center gap-2">
                  <Lock
                    className="h-4 w-4 shrink-0 text-status-info"
                    aria-hidden="true"
                  />
                  <h2
                    id={titleId}
                    className="text-base font-medium text-ink-primary"
                  >
                    输入访问口令
                  </h2>
                </div>
                <p
                  id={descId}
                  className="mt-2 text-xs leading-5 text-ink-secondary"
                >
                  检测到远程访问保护已开启，请输入访问口令以解锁控制台。
                </p>

                <form className="mt-4" onSubmit={handleSubmit} noValidate>
                  <label htmlFor={pinId} className="gab-eyebrow">
                    访问口令
                  </label>
                  <div className="optical-prism prism-focus-within mt-2 flex h-11 items-center gap-2.5 rounded-xl bg-surface-1 px-3.5 transition-colors focus-within:bg-surface-2">
                    <Lock
                      className="h-4 w-4 shrink-0 text-ink-subtle"
                      aria-hidden="true"
                    />
                    <input
                      id={pinId}
                      type="password"
                      value={pin}
                      onChange={(event) => {
                        setPin(event.target.value);
                        if (error) setError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        event.preventDefault();
                        void submitPin();
                      }}
                      autoFocus
                      autoComplete="current-password"
                      placeholder="请输入访问口令"
                      disabled={busy}
                      className="h-full min-w-0 flex-1 bg-transparent font-mono text-sm tracking-[0.2em] text-ink-primary outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-subtle disabled:opacity-60"
                    />
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-surface-hover px-3.5 py-2.5">
                    <span className="text-xs text-ink-secondary">
                      记住本设备登录
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={remember}
                      aria-label="记住本设备登录"
                      onClick={() => setRemember((value) => !value)}
                      className="optical-switch"
                    />
                  </div>

                  <p
                    className="optical-field-error mt-2 min-h-[20px] text-xs leading-5"
                    role="alert"
                  >
                    {error ?? ""}
                  </p>

                  <button
                    type="submit"
                    disabled={busy}
                    className="optical-btn-primary inline-flex h-10 w-full items-center justify-center whitespace-nowrap rounded-full px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {busy ? "验证中…" : "解锁控制台"}
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}

export default RemoteAuthModal;
