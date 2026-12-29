import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Gamepad2, Wrench } from "lucide-react";
import {
  getApiEndpointRevision,
  getGameIconUrl,
  getToolIconUrl,
  subscribeApiEndpointRevision,
} from "../api/client.js";

/** Load lifecycle reported by `<GameIcon />` to callers that need extraction feedback. */
export type GameIconLoadStatus = "loaded" | "fallback";

export interface GameIconGame {
  id?: string;
  name?: string;
  platform?: string;
  game_exec_path?: string;
  emulator_path?: string;
  emulator_dir?: string;
  emulator_package?: string;
  android_package?: string;
  package_name?: string;
  exec_path?: string;
  icon_key?: string;
}

export interface GameIconProps {
  game?: GameIconGame | null;
  /** Rendered square size in CSS pixels. Defaults to 20. */
  size?: number;
  /** Cache-buster forwarded as the backend `v` query parameter. */
  revision?: number | string;
  className?: string;
  /** Explicit preview URL (e.g. modal icon extraction preview) overriding the computed URL. */
  overrideUrl?: string;
  onLoadStatus?: (status: GameIconLoadStatus) => void;
}

export interface ToolAvatarTool {
  id?: string;
  name?: string;
  exec_path?: string;
  root_dir?: string;
  adapter_id?: string;
  icon_key?: string;
}

export interface ToolAvatarProps {
  tool?: ToolAvatarTool | null;
  /** Rendered square size in CSS pixels. Defaults to 28. */
  size?: number;
  revision?: number | string;
  className?: string;
}

/** Subscribe to remote endpoint/auth changes so icon URLs refresh in place. */
function useApiEndpointRevision(): number {
  return useSyncExternalStore(
    subscribeApiEndpointRevision,
    getApiEndpointRevision,
    getApiEndpointRevision
  );
}

/**
 * Bucket icon request pixel sizes for HiDPI / Retina displays (125%–300% DPI) so
 * cached PNGs (e.g. 128×128 Android icons) and Windows PE icon resources are never
 * downsampled below physical pixel resolution and upscaled blurry by the browser.
 */
function resolveHiDpiIconRequestSize(cssSize: number): number {
  const base = Math.max(16, Math.round(Number(cssSize) || 64));
  const dpr =
    typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
      ? Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio)))
      : 2;
  const target = base * dpr;
  if (target <= 64) return 64;
  if (target <= 128) return 128;
  return 256;
}

function resolveGameIconUrl(
  game: GameIconGame | null | undefined,
  size: number,
  revision: number | string | undefined,
  overrideUrl: string | undefined
): string {
  const explicit = (overrideUrl ?? "").trim();
  if (explicit) return explicit;
  if (!game) return "";

  const execPath = (game.game_exec_path || game.exec_path || "").trim();
  const packageName = (
    game.android_package ||
    game.package_name ||
    game.emulator_package ||
    ""
  ).trim();
  const emuDir = (game.emulator_dir || game.emulator_path || "").trim();

  // Mirrors legacy `buildGameIconUrlFromGame`: require an executable path or package name.
  if (!execPath && !packageName) return "";

  const revisionText =
    revision === undefined || revision === null ? "" : String(revision).trim();

  const resolved = getGameIconUrl({
    path: execPath || undefined,
    package: packageName || undefined,
    emu_dir: emuDir || undefined,
    size: resolveHiDpiIconRequestSize(size),
    v: revisionText || undefined,
  });
  return typeof resolved === "string" ? resolved.trim() : "";
}

/**
 * Game icon loaded from the host backend (`/api/games/icon`) with a restrained
 * neutral Lucide glyph fallback when no extractable icon is available.
 * Query parameters match legacy `buildGameIconUrlFromGame` + `/api/games/icon`.
 */
export function GameIcon({
  game = null,
  size = 20,
  revision,
  className = "",
  overrideUrl,
  onLoadStatus,
}: GameIconProps) {
  const endpointRevision = useApiEndpointRevision();
  const url = resolveGameIconUrl(game, size, revision, overrideUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const lastStatusRef = useRef<GameIconLoadStatus | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;

  // Reset failure cache whenever the computed URL or host endpoint changes so a new
  // path/package/host/token retries the real extracted icon.
  useEffect(() => {
    setFailedUrl(null);
    lastStatusRef.current = null;
  }, [endpointRevision, url]);

  useEffect(() => {
    if (showImage) return;
    if (lastStatusRef.current === "fallback") return;
    lastStatusRef.current = "fallback";
    onLoadStatus?.("fallback");
  }, [endpointRevision, onLoadStatus, showImage, url]);

  // Cached images may finish before React attaches onLoad; probe completeness and
  // treat a completed-but-empty image as a failed extraction.
  useEffect(() => {
    if (!showImage) return;
    const probeLoaded = () => {
      const img = imgRef.current;
      if (!img || !img.complete || img.naturalWidth <= 0) return;
      if (lastStatusRef.current === "loaded") return;
      lastStatusRef.current = "loaded";
      onLoadStatus?.("loaded");
    };
    probeLoaded();
    const timer = window.setTimeout(() => {
      const img = imgRef.current;
      if (!img || !img.complete) return;
      if (img.naturalWidth > 0) {
        probeLoaded();
      } else if (failedUrl !== url) {
        setFailedUrl(url);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [endpointRevision, failedUrl, onLoadStatus, showImage, url]);

  if (showImage) {
    return (
      <img
        ref={imgRef}
        src={url}
        alt={(game?.name ?? "").trim()}
        width={size}
        height={size}
        draggable={false}
        className={[
          size >= 32 ? "rounded-lg" : "rounded-[6px]",
          "object-contain shrink-0",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ width: size, height: size }}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.complete && img.naturalWidth === 0) {
            setFailedUrl(url);
            return;
          }
          lastStatusRef.current = "loaded";
          onLoadStatus?.("loaded");
        }}
        onError={() => setFailedUrl(url)}
      />
    );
  }

  const name = (game?.name ?? "").trim();
  const glyphSize = Math.max(10, Math.round(size * 0.72));

  return (
    <span
      role="img"
      aria-label={name ? `${name} 图标` : "游戏图标"}
      title={name || undefined}
      className={[
        "inline-flex shrink-0 select-none items-center justify-center text-ink-tertiary",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: size, height: size }}
    >
      <Gamepad2
        aria-hidden="true"
        strokeWidth={1.75}
        style={{ width: glyphSize, height: glyphSize }}
      />
    </span>
  );
}

/**
 * Tool icon avatar loaded from the host backend (`/api/tools/{id}/icon`) with a
 * restrained neutral Lucide glyph fallback when no icon is available.
 */
export function ToolAvatar({
  tool = null,
  size = 28,
  revision,
  className = "",
}: ToolAvatarProps) {
  const endpointRevision = useApiEndpointRevision();
  const url = tool?.id
    ? getToolIconUrl(tool.id, revision, resolveHiDpiIconRequestSize(size))
    : "";
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;

  useEffect(() => {
    setFailedUrl(null);
  }, [endpointRevision, url]);

  useEffect(() => {
    if (!showImage) return;
    const timer = window.setTimeout(() => {
      const img = imgRef.current;
      if (!img || !img.complete) return;
      if (img.naturalWidth === 0 && failedUrl !== url) {
        setFailedUrl(url);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [endpointRevision, failedUrl, showImage, url]);

  if (showImage) {
    return (
      <img
        ref={imgRef}
        src={url}
        alt=""
        width={size}
        height={size}
        draggable={false}
        className={[
          "rounded-lg object-contain shrink-0 bg-surface-3/60",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ width: size, height: size }}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.complete && img.naturalWidth === 0) {
            setFailedUrl(url);
          }
        }}
        onError={() => setFailedUrl(url)}
      />
    );
  }

  const title = (tool?.name ?? "").trim();
  const glyphSize = Math.max(10, Math.round(size * 0.72));

  return (
    <span
      role="img"
      aria-label={title ? `${title} 图标` : "脚本图标"}
      title={title || undefined}
      className={[
        "inline-flex shrink-0 select-none items-center justify-center text-ink-tertiary",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: size, height: size }}
    >
      <Wrench
        aria-hidden="true"
        strokeWidth={1.75}
        style={{ width: glyphSize, height: glyphSize }}
      />
    </span>
  );
}
