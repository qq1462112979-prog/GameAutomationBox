import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Lock } from "lucide-react";
import { loginRemotePin, setRemoteAuthToken } from "../../api/client.js";
import {
  configStore,
  runtimeStore,
  useAuthRequired,
  wsBridge,
} from "../../store/index.js";
import { ModalShell } from "../overlay/ModalShell.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton, OpticalToggle } from "../ui/index.js";

/**
 * Blocking frosted remote-access PIN dialog shown whenever `useAuthRequired()` is true.
 * Backed by `ModalShell` (centered `.optical-dialog[data-open="true"]`,
 * `pointer-events-auto`, natively scrollable, ref-counted viewport lock, focus trap).
 */
export function RemoteAuthModal() {
  const authRequired = useAuthRequired();

  const titleId = useId();
  const pinId = useId();
  const pinInputRef = useRef<HTMLInputElement | null>(null);

  const [pin, setPin] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authRequired) return;
    setPin("");
    setError(null);
    setBusy(false);
  }, [authRequired]);

  const submitPin = async () => {
    if (busy) return;
    const trimmed = pin.trim();
    if (!trimmed) {
      setError("请输入访问口令");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await loginRemotePin(trimmed, remember);
      if (!result || result.success === false) {
        setError("口令验证失败");
        setPin("");
        setBusy(false);
        return;
      }
      if (typeof result.token === "string" && result.token.trim().length > 0) {
        setRemoteAuthToken(result.token);
      }
      runtimeStore.setAuthRequired(false);
      setPin("");
      setBusy(false);
      await wsBridge.bootstrap();
      void configStore.refreshAll().catch(() => {});
    } catch (err) {
      setError(describeError(err, "口令验证失败"));
      setPin("");
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPin();
  };

  return (
    <ModalShell
      open={authRequired}
      onClose={() => {}}
      size="sm"
      variant="frosted"
      role="dialog"
      ariaLabel="输入访问口令"
      closeOnBackdrop={false}
      closeOnEscape={false}
      hideCloseButton
      busy={busy}
      initialFocusRef={pinInputRef}
      header={null}
      bodyClassName="p-5"
      className="max-w-[400px]"
    >
      <div className="flex gap-3.5">
        <span
          className="w-[2px] shrink-0 self-stretch rounded-opt-md bg-status-info"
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
              className="optical-display-cjk text-base font-medium text-ink-primary"
            >
              输入访问口令
            </h2>
          </div>
          <form className="mt-4" onSubmit={handleSubmit} noValidate>
            <label htmlFor={pinId} className="gab-eyebrow">
              访问口令
            </label>
            <div
              data-invalid={error ? "true" : "false"}
              className="optical-prism prism-hover prism-focus-within mt-2 flex h-9 items-center gap-2.5 rounded-opt-md bg-surface-2 px-3.5 transition-colors duration-150 focus-within:bg-surface-3"
            >
              <Lock
                className="h-4 w-4 shrink-0 text-ink-muted"
                aria-hidden="true"
              />
              <input
                ref={pinInputRef}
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
                autoComplete="current-password"
                placeholder="请输入访问口令"
                disabled={busy}
                className="h-full min-w-0 flex-1 bg-transparent font-mono text-sm tracking-[0.2em] text-ink-primary outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-muted disabled:cursor-not-allowed"
              />
            </div>

            <div className="mt-3 flex items-center justify-between gap-3 rounded-opt-md bg-surface-2 px-3.5 py-2.5">
              <span className="text-xs text-ink-secondary">
                记住本设备登录
              </span>
              <OpticalToggle
                checked={remember}
                onChange={setRemember}
                ariaLabel="记住本设备登录"
              />
            </div>

            <p
              className="optical-field-error mt-2 min-h-[20px] text-xs leading-5"
              role="alert"
            >
              {error ?? ""}
            </p>

            <GabButton
              type="submit"
              variant="primary"
              size="lg"
              disabled={busy}
              className="mt-1 w-full"
            >
              {busy ? "验证中…" : "解锁控制台"}
            </GabButton>
          </form>
        </div>
      </div>
    </ModalShell>
  );
}

export default RemoteAuthModal;
