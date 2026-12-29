import { probeRemoteHandshakeAt } from "../api/client.js";
import type { RemoteHandshakeResponse } from "../api/types.js";

export type EndpointRouteKind = "lan" | "tailscale" | "astral" | "custom";

export interface EndpointRouteInfo {
  kind: EndpointRouteKind;
  label: string;
}

export type EndpointAttemptReason =
  | "timeout"
  | "network_error"
  | "http_error"
  | "invalid_response"
  | "server_id_mismatch";

export interface EndpointRaceAttempt {
  url: string;
  ok: boolean;
  route: EndpointRouteInfo;
  serverId?: string;
  reason?: EndpointAttemptReason;
  error?: string;
  latencyMs?: number;
}

export interface RaceHostEndpointsParams {
  candidateUrls: string[];
  lastActiveUrl?: string | null;
  expectedServerId?: string | null;
  timeoutMs?: number;
  probeFn?: typeof probeRemoteHandshakeAt;
}

export interface RaceHostEndpointsResult {
  matchedUrl: string;
  route: EndpointRouteInfo;
  handshake: RemoteHandshakeResponse;
  attempts: EndpointRaceAttempt[];
}

export class EndpointRaceError extends Error {
  readonly attempts: EndpointRaceAttempt[];

  constructor(message: string, attempts: EndpointRaceAttempt[]) {
    super(message);
    this.name = "EndpointRaceError";
    this.attempts = attempts;
  }
}

function parseIpv4(hostname: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return null;
  const parts = hostname.split(".").map((part) => Number(part));
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

/** Classifies an endpoint URL into LAN / Tailscale / Astral / custom-public route. */
export function classifyEndpointRoute(url: string): EndpointRouteInfo {
  let hostname = "";
  const trimmed = (url || "").trim();
  if (trimmed) {
    try {
      const withScheme = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `http://${trimmed}`;
      hostname = new URL(withScheme).hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "");
    } catch {
      hostname = "";
    }
  }

  if (!hostname) {
    return { kind: "custom", label: "自定义远程" };
  }

  const ip = parseIpv4(hostname);
  if (
    hostname === "ts.net" ||
    hostname.endsWith(".ts.net") ||
    (ip &&
      ip[0] === 100 &&
      ip[1] >= 64 &&
      ip[1] <= 127)
  ) {
    return { kind: "tailscale", label: "Tailscale" };
  }

  if (ip && ip[0] === 10 && ip[1] === 126) {
    return { kind: "astral", label: "Astral" };
  }

  const isRfc1918 =
    ip !== null &&
    (ip[0] === 10 ||
      (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
      (ip[0] === 192 && ip[1] === 168) ||
      ip[0] === 127);
  const isLocalHostname =
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".home.arpa");
  if (isRfc1918 || isLocalHostname) {
    return { kind: "lan", label: "局域网" };
  }

  return { kind: "custom", label: "自定义远程" };
}

function normalizeEndpointUrl(raw: string): string {
  let cleaned = (raw || "").trim();
  if (!cleaned) return "";
  cleaned = cleaned.replace(/\/+$/, "");
  if (/\/mobile$/i.test(cleaned)) cleaned = cleaned.slice(0, -7);
  else if (/\/m$/i.test(cleaned)) cleaned = cleaned.slice(0, -2);
  return cleaned.replace(/\/+$/, "");
}

interface ProbeOutcome {
  attempt: EndpointRaceAttempt;
  handshake?: RemoteHandshakeResponse;
}

async function probeOne(
  url: string,
  timeoutMs: number,
  probeFn: typeof probeRemoteHandshakeAt,
  expectedServerId: string,
): Promise<ProbeOutcome> {
  const route = classifyEndpointRoute(url);
  const startedAt = Date.now();
  try {
    const handshake = await probeFn(url, timeoutMs);
    const latencyMs = Date.now() - startedAt;
    if (!handshake || typeof handshake !== "object") {
      return {
        attempt: {
          url,
          ok: false,
          route,
          reason: "invalid_response",
          error: "无效的握手响应",
          latencyMs,
        },
      };
    }
    const serverId =
      typeof handshake.server_id === "string" ? handshake.server_id : "";
    if (expectedServerId && serverId !== expectedServerId) {
      return {
        attempt: {
          url,
          ok: false,
          route,
          serverId,
          reason: "server_id_mismatch",
          error: `主机指纹不匹配 (${serverId || "empty"} != ${expectedServerId})`,
          latencyMs,
        },
      };
    }
    return {
      attempt: {
        url,
        ok: true,
        route,
        serverId,
        latencyMs,
      },
      handshake,
    };
  } catch (error: unknown) {
    const latencyMs = Date.now() - startedAt;
    const message =
      error instanceof Error && error.message ? error.message : "连接探测失败";
    const status =
      typeof error === "object" && error !== null && "status" in error
        ? Number((error as { status?: unknown }).status)
        : 0;
    let reason: EndpointAttemptReason = "network_error";
    if (Number.isFinite(status) && status >= 400) {
      reason = "http_error";
    } else if (/timeout|abort|超时/i.test(message)) {
      reason = "timeout";
    }
    return {
      attempt: {
        url,
        ok: false,
        route,
        reason,
        error: message,
        latencyMs,
      },
    };
  }
}

/**
 * Races candidate endpoints: `lastActiveUrl` gets strict priority; on failure
 * all remaining candidate URLs are probed concurrently and the first valid,
 * fingerprint-matching endpoint wins.
 */
export async function raceHostEndpoints(
  params: RaceHostEndpointsParams,
): Promise<RaceHostEndpointsResult> {
  const timeoutMs = params.timeoutMs ?? 2500;
  const probeFn = params.probeFn ?? probeRemoteHandshakeAt;
  const expectedServerId = (params.expectedServerId ?? "").trim();

  const candidates: string[] = [];
  const addCandidate = (raw?: string | null): void => {
    if (!raw) return;
    const normalized = normalizeEndpointUrl(raw);
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };
  addCandidate(params.lastActiveUrl);
  for (const raw of params.candidateUrls ?? []) addCandidate(raw);

  if (candidates.length === 0) {
    throw new EndpointRaceError("没有可用的候选接入地址", []);
  }

  const priorityUrl = params.lastActiveUrl
    ? normalizeEndpointUrl(params.lastActiveUrl)
    : "";
  const attempts: EndpointRaceAttempt[] = [];

  if (priorityUrl && candidates.includes(priorityUrl)) {
    const outcome = await probeOne(
      priorityUrl,
      timeoutMs,
      probeFn,
      expectedServerId,
    );
    attempts.push(outcome.attempt);
    if (outcome.attempt.ok && outcome.handshake) {
      return {
        matchedUrl: priorityUrl,
        route: outcome.attempt.route,
        handshake: outcome.handshake,
        attempts,
      };
    }
  }

  const remaining = candidates.filter((url) => url !== priorityUrl);
  if (remaining.length === 0) {
    throw new EndpointRaceError("所有候选地址均无法连接", attempts);
  }

  return new Promise<RaceHostEndpointsResult>((resolve, reject) => {
    const settled: Array<EndpointRaceAttempt | undefined> = new Array(
      remaining.length,
    );
    let pending = remaining.length;
    let finished = false;

    remaining.forEach((url, index) => {
      void probeOne(url, timeoutMs, probeFn, expectedServerId).then((outcome) => {
        settled[index] = outcome.attempt;
        if (finished) return;

        if (outcome.attempt.ok && outcome.handshake) {
          finished = true;
          const allAttempts = [
            ...attempts,
            ...settled.filter((item): item is EndpointRaceAttempt => Boolean(item)),
          ];
          resolve({
            matchedUrl: url,
            route: outcome.attempt.route,
            handshake: outcome.handshake,
            attempts: allAttempts,
          });
          return;
        }

        pending -= 1;
        if (pending === 0) {
          finished = true;
          reject(
            new EndpointRaceError("所有候选地址均无法连接", [
              ...attempts,
              ...settled.filter((item): item is EndpointRaceAttempt =>
                Boolean(item),
              ),
            ]),
          );
        }
      });
    });
  });
}
