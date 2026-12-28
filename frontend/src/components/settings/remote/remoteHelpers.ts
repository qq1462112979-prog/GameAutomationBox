import type { RemoteEndpointItem } from "../../../api/types.js";
import type { GabStatusTone } from "../../ui/index.js";

export type EndpointBadgeTone = GabStatusTone;

export function describeEndpointKind(kind?: string): {
  label: string;
  tone: EndpointBadgeTone;
} {
  switch ((kind || "").toLowerCase()) {
    case "custom":
      return { label: "自定义", tone: "info" };
    case "vpn":
      return { label: "虚拟局域网", tone: "info" };
    case "primary":
      return { label: "首选局域网", tone: "success" };
    case "lan":
      return { label: "局域网", tone: "success" };
    case "virtual":
      return { label: "虚拟网卡", tone: "neutral" };
    case "local":
      return { label: "本机", tone: "neutral" };
    default:
      return { label: "网络", tone: "neutral" };
  }
}

export function formatEndpointDisplayName(label: string, kindLabel: string): string {
  const trimmed = (label || "").trim();
  if (!trimmed) return kindLabel;
  if (trimmed === kindLabel) return trimmed;
  if (trimmed.startsWith(`${kindLabel} (`) && trimmed.endsWith(")")) {
    const inner = trimmed.slice(kindLabel.length + 2, -1).trim();
    if (inner) return inner;
  }
  return trimmed;
}

export function describeClientType(clientType?: string): {
  label: string;
  tone: EndpointBadgeTone;
} {
  switch ((clientType || "").toLowerCase()) {
    case "android_app":
      return { label: "Android 客户端", tone: "info" };
    case "mobile_pwa":
      return { label: "移动端 PWA", tone: "success" };
    case "web_desktop":
      return { label: "远程网页", tone: "neutral" };
    default:
      return { label: "API 客户端", tone: "neutral" };
  }
}

/**
 * Ensures an SVG string contains the XML SVG namespace before encoding into a data URI,
 * preventing broken <img> rendering in browsers that require standalone XML namespaces.
 */
export function encodeQrSvgDataUri(svg?: string | null): string | null {
  const raw = (svg ?? "").trim();
  if (!raw) return null;
  const normalized =
    raw.includes("xmlns=")
      ? raw
      : raw.replace(/<svg(\s|>)/i, '<svg xmlns="http://www.w3.org/2000/svg"$1');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatRelativeTime(unixSec?: number): string {
  if (!unixSec || !Number.isFinite(unixSec)) return "未知";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - unixSec));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export function formatExpiryDate(unixSec?: number): string {
  if (!unixSec || !Number.isFinite(unixSec)) return "—";
  try {
    return new Date(unixSec * 1000).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

export function pickDefaultEndpoint(
  endpoints: RemoteEndpointItem[],
  currentSelected: string,
): string {
  if (endpoints.length === 0) return "";
  if (currentSelected && endpoints.some((ep) => ep.base_url === currentSelected)) {
    return currentSelected;
  }
  const preferred =
    endpoints.find((ep) => ep.kind === "custom") ??
    endpoints.find((ep) => ep.kind === "primary") ??
    endpoints.find((ep) => ep.kind === "vpn") ??
    endpoints.find((ep) => ep.kind !== "local") ??
    endpoints[0];
  return preferred?.base_url ?? "";
}

export function validatePortInput(raw: string): {
  valid: boolean;
  port: number | null;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, port: null, error: "请输入监听端口号 (1024–65535)" };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, port: null, error: "端口必须为纯数字" };
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    return { valid: false, port: null, error: "监听端口需在 1024–65535 之间" };
  }
  return { valid: true, port: num, error: null };
}

export function buildLocalPreviewMobileUrl(runtimePort?: number): string {
  if (typeof window === "undefined") {
    return `http://127.0.0.1:${runtimePort ?? 8765}/m`;
  }
  const { protocol, hostname, port } = window.location;
  const isLoopback =
    hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  if (isLoopback) {
    const effectivePort = runtimePort ? String(runtimePort) : port;
    const portSuffix = effectivePort ? `:${effectivePort}` : "";
    return `${protocol}//${hostname}${portSuffix}/m`;
  }
  return `${window.location.origin}/m`;
}
