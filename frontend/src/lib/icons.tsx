import { useEffect, useRef, useState } from "react";
import { getGameIconUrl, getToolIconUrl } from "../api/client.js";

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

interface MonogramPalette {
  background: string;
  foreground: string;
  border: string;
}

const MONOGRAM_PALETTE: readonly MonogramPalette[] = [
  { background: "rgba(59, 130, 246, 0.22)", foreground: "#3b82f6", border: "rgba(59, 130, 246, 0.38)" },
  { background: "rgba(16, 185, 129, 0.22)", foreground: "#10b981", border: "rgba(16, 185, 129, 0.38)" },
  { background: "rgba(245, 158, 11, 0.22)", foreground: "#f59e0b", border: "rgba(245, 158, 11, 0.38)" },
  { background: "rgba(236, 72, 153, 0.22)", foreground: "#ec4899", border: "rgba(236, 72, 153, 0.38)" },
  { background: "rgba(139, 92, 246, 0.22)", foreground: "#8b5cf6", border: "rgba(139, 92, 246, 0.38)" },
  { background: "rgba(20, 184, 166, 0.22)", foreground: "#14b8a6", border: "rgba(20, 184, 166, 0.38)" },
  { background: "rgba(249, 115, 22, 0.22)", foreground: "#f97316", border: "rgba(249, 115, 22, 0.38)" },
  { background: "rgba(99, 102, 241, 0.22)", foreground: "#6366f1", border: "rgba(99, 102, 241, 0.38)" },
];

function hashStringFnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function getPalette(seed: string): MonogramPalette {
  const index = hashStringFnv1a(seed) % MONOGRAM_PALETTE.length;
  return MONOGRAM_PALETTE[index] ?? MONOGRAM_PALETTE[0];
}

function getMonogram(name: string | undefined, fallback: string): string {
  const clean = (name ?? "").trim();
  if (!clean) return fallback;
  const words = clean.split(/[\s_\-./]+/).filter(Boolean);
  if (words.length >= 2) {
    const first = Array.from(words[0] ?? "")[0] ?? "";
    const second = Array.from(words[1] ?? "")[0] ?? "";
    if (/^[\x00-\x7F]$/.test(first) && /^[\x00-\x7F]$/.test(second)) {
      return `${first}${second}`.toUpperCase();
    }
  }
  const characters = Array.from(clean).filter((char) => char.trim().length > 0);
  if (characters.length === 0) return fallback;
  const head = characters.slice(0, 2).join("");
  return /^[\x00-\x7F]+$/.test(head) ? head.toUpperCase() : head;
}

function getGameFallbackInitials(game: GameIconGame | null | undefined): string {
  const name = (game?.name ?? "").trim();
  if (name) return getMonogram(name, "G");
  const platform = (game?.platform ?? "").trim().toLowerCase();
  if (platform === "pc") return "PC";
  if (platform === "emulator" || platform === "android") return "安卓";
  const iconKey = (game?.icon_key ?? "").trim();
  if (iconKey && iconKey.toLowerCase() !== "generic") {
    return getMonogram(iconKey, "G");
  }
  return "G";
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
 * Game icon with automatic graceful fallback to a deterministic monogram badge.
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
  const url = resolveGameIconUrl(game, size, revision, overrideUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const lastStatusRef = useRef<GameIconLoadStatus | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;

  // Reset failure cache whenever the computed URL changes so a new path/package retries.
  useEffect(() => {
    setFailedUrl(null);
    lastStatusRef.current = null;
  }, [url]);

  useEffect(() => {
    if (showImage) return;
    if (lastStatusRef.current === "fallback") return;
    lastStatusRef.current = "fallback";
    onLoadStatus?.("fallback");
  }, [onLoadStatus, showImage, url]);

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
  }, [failedUrl, onLoadStatus, showImage, url]);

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

  const initials = getGameFallbackInitials(game);
  const palette = getPalette(
    game?.id || game?.icon_key || game?.name || "game"
  );
  const name = (game?.name ?? "").trim();

  return (
    <span
      role="img"
      aria-label={name ? `${name} 图标` : "游戏图标"}
      title={name || undefined}
      className={[
        "inline-flex shrink-0 select-none items-center justify-center border font-semibold leading-none text-ink-primary",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        width: size,
        height: size,
        borderRadius: size >= 32 ? 10 : 6,
        backgroundColor: palette.background,
        borderColor: palette.border,
        fontSize: Math.max(9, Math.round(size * 0.42)),
      }}
    >
      {initials}
    </span>
  );
}

/**
 * Tool icon avatar with a deterministic colored monogram fallback (matches legacy
 * `getToolAvatarHtml` positioning while avoiding broken images).
 */
export function ToolAvatar({
  tool = null,
  size = 28,
  revision,
  className = "",
}: ToolAvatarProps) {
  const url = tool?.id
    ? getToolIconUrl(tool.id, revision, resolveHiDpiIconRequestSize(size))
    : "";
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;

  useEffect(() => {
    setFailedUrl(null);
  }, [url]);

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
  }, [failedUrl, showImage, url]);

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

  const labelName = (tool?.name ?? "").trim() || (tool?.id ?? "").trim();
  const initials = getMonogram(labelName, "T");
  const palette = getPalette(tool?.id || tool?.name || tool?.icon_key || "tool");
  const title = (tool?.name ?? "").trim();

  return (
    <span
      role="img"
      aria-label={title ? `${title} 图标` : "脚本图标"}
      title={title || undefined}
      className={[
        "inline-flex shrink-0 select-none items-center justify-center border font-semibold leading-none text-ink-primary",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        width: size,
        height: size,
        borderRadius: size >= 36 ? 10 : 8,
        backgroundColor: palette.background,
        borderColor: palette.border,
        fontSize: Math.max(10, Math.round(size * 0.4)),
      }}
    >
      {initials}
    </span>
  );
}
