/**
 * Unified parser for all GAB pairing payload formats:
 * 1. Deep link produced by `gab/services/remote_network.py::build_app_pairing_uri`
 *    (`gab://pair?v=2&code=...&sid=...&name=...&urls=...`, optional `payload=`).
 * 2. Raw JSON string of the `/api/remote/pairing-qr` `app_payload` object.
 * 3. Single-endpoint web URLs (`http(s)://host:port/m?pair=CODE` or plain base URL).
 */
export interface ParsedPairPayload {
  version?: number;
  serverId: string;
  serverName: string;
  code: string;
  candidateUrls: string[];
  ttlSeconds?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeBaseUrl(raw: string): string {
  let cleaned = (raw || "").trim();
  if (!cleaned) return "";
  if (/^gab:/i.test(cleaned)) return "";
  if (!/^https?:\/\//i.test(cleaned)) {
    if (/^[a-z0-9.\-[\]:]+(?:\/|$)/i.test(cleaned)) {
      cleaned = `http://${cleaned}`;
    } else {
      return "";
    }
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (!parsed.hostname) return "";
    let pathname = parsed.pathname.replace(/\/+$/, "");
    if (/\/mobile$/i.test(pathname)) {
      pathname = pathname.slice(0, -7);
    } else if (/\/m$/i.test(pathname)) {
      pathname = pathname.slice(0, -2);
    }
    pathname = pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  } catch {
    return "";
  }
}

function pushUniqueUrl(target: string[], raw: unknown): void {
  if (typeof raw !== "string") return;
  const normalized = normalizeBaseUrl(raw);
  if (normalized && !target.includes(normalized)) {
    target.push(normalized);
  }
}

function pushUrlList(target: string[], raw: unknown): void {
  if (raw === null || raw === undefined) return;
  if (Array.isArray(raw)) {
    for (const item of raw) pushUrlList(target, item);
    return;
  }
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) pushUrlList(target, item);
        return;
      }
    } catch {
      // Not a JSON array; fall through to comma splitting.
    }
  }
  const segments = trimmed.includes(",")
    ? trimmed.split(/[,\n\r]+/)
    : [trimmed];
  for (const segment of segments) {
    let piece = segment.trim();
    if (!piece) continue;
    if (/%[0-9a-f]{2}/i.test(piece)) {
      try {
        piece = decodeURIComponent(piece);
      } catch {
        // Keep raw value when malformed percent-encoding.
      }
    }
    const parts = piece.includes(",") ? piece.split(",") : [piece];
    for (const part of parts) pushUniqueUrl(target, part);
  }
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function pickNumber(
  record: Record<string, unknown>,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function collectCandidateUrls(record: Record<string, unknown>): string[] {
  const urls: string[] = [];
  for (const key of [
    "candidate_urls",
    "candidateUrls",
    "urls",
    "url",
    "base_url",
    "baseUrl",
  ]) {
    if (key in record) pushUrlList(urls, record[key]);
  }
  return urls;
}

function parseRecord(record: Record<string, unknown>): ParsedPairPayload | null {
  let source = record;
  if (isRecord(record.payload)) {
    source = { ...record, ...record.payload };
  }
  const serverId = pickString(source, ["server_id", "serverId", "sid"]);
  const serverName = pickString(source, ["server_name", "serverName", "name"]);
  const code = pickString(source, [
    "code",
    "pair",
    "pair_code",
    "pairCode",
  ]);
  const version = pickNumber(source, ["version", "v"]);
  const ttlSeconds = pickNumber(source, [
    "ttl_seconds",
    "ttlSeconds",
    "ttl",
  ]);
  const candidateUrls = collectCandidateUrls(source);
  if (candidateUrls.length === 0) return null;
  return {
    ...(version !== undefined ? { version } : {}),
    serverId,
    serverName,
    code,
    candidateUrls,
    ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
  };
}

function decodeBase64Utf8(raw: string): string | null {
  try {
    if (typeof atob !== "function") return null;
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/").trim();
    if (!normalized) return null;
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      "=",
    );
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder().decode(bytes);
    }
    let encoded = "";
    for (const byte of bytes) {
      encoded += `%${byte.toString(16).padStart(2, "0")}`;
    }
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function parsePayloadParameter(raw: string): Record<string, unknown> | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  try {
    const decoded = decodeURIComponent(trimmed);
    if (decoded !== trimmed) candidates.push(decoded);
  } catch {
    // Keep raw candidate only.
  }
  for (const candidate of candidates) {
    if (candidate.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (isRecord(parsed)) return parsed;
      } catch {
        // Try base64 fallback below.
      }
    }
  }
  for (const candidate of candidates) {
    const text = decodeBase64Utf8(candidate);
    if (!text) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Not decodable payload.
    }
  }
  return null;
}

function parseGabDeepLink(trimmed: string): ParsedPairPayload | null {
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const queryRecord: Record<string, unknown> = {};
  parsed.searchParams.forEach((value, key) => {
    const existing = queryRecord[key];
    if (existing === undefined) {
      queryRecord[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      queryRecord[key] = [existing, value];
    }
  });

  const payloadParam =
    parsed.searchParams.get("payload") ||
    parsed.searchParams.get("p") ||
    parsed.searchParams.get("data") ||
    "";
  const payloadRecord = payloadParam
    ? parsePayloadParameter(payloadParam)
    : null;

  const queryParsed = parseRecord(queryRecord);
  const payloadParsed = payloadRecord ? parseRecord(payloadRecord) : null;
  if (!queryParsed && !payloadParsed) return null;

  const candidateUrls: string[] = [];
  for (const url of [
    ...(queryParsed?.candidateUrls ?? []),
    ...(payloadParsed?.candidateUrls ?? []),
  ]) {
    if (!candidateUrls.includes(url)) candidateUrls.push(url);
  }
  if (candidateUrls.length === 0) return null;

  const version = queryParsed?.version ?? payloadParsed?.version;
  const ttlSeconds = queryParsed?.ttlSeconds ?? payloadParsed?.ttlSeconds;
  return {
    ...(version !== undefined ? { version } : {}),
    serverId: queryParsed?.serverId || payloadParsed?.serverId || "",
    serverName: queryParsed?.serverName || payloadParsed?.serverName || "",
    code: queryParsed?.code || payloadParsed?.code || "",
    candidateUrls,
    ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
  };
}

function parseWebUrl(trimmed: string): ParsedPairPayload | null {
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const baseUrl = normalizeBaseUrl(trimmed);
  if (!baseUrl) return null;
  const code = (
    parsed.searchParams.get("pair") ||
    parsed.searchParams.get("code") ||
    ""
  ).trim();
  const serverId = (parsed.searchParams.get("server_id") || "").trim();
  const serverName = (parsed.searchParams.get("server_name") || "").trim();
  return {
    serverId,
    serverName,
    code,
    candidateUrls: [baseUrl],
  };
}

export function parsePairingPayload(raw: string): ParsedPairPayload | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;

  if (/^gab:/i.test(trimmed)) {
    return parseGabDeepLink(trimmed);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return parseWebUrl(trimmed);
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return parseRecord(parsed);
    } catch {
      return null;
    }
  }
  return null;
}
