import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { WebhookEvent } from "@/lib/types";

export const WEBHOOK_TIMEOUT_MS = 10_000; // 10s — far below DB 300s stale lock
export const WEBHOOK_STALE_LOCK_SECONDS = 300;
export const WEBHOOK_DEFAULT_BATCH_SIZE = 5;
export const WEBHOOK_MAX_BATCH_SIZE = 25;
export const WEBHOOK_MAX_CONCURRENCY = 3;
export const WEBHOOK_BATCH_DEADLINE_MS = 25_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 4096; // 4 KB streaming cap
export const WEBHOOK_MAX_RESPONSE_CHARS = 2000;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

export interface RecordWebhookAttemptInput {
  eventId: string;
  attemptNumber: number;
  requestUrl: string;
  succeeded: boolean;
  httpStatus: number | null;
  responseBody: string | null;
  errorMessage: string | null;
  durationMs: number;
  retryDelaySeconds: number | null;
  forceDeadLetter: boolean;
}

export interface RecordWebhookAttemptOutput {
  found: boolean;
  applied: boolean;
  reason?: "terminal_state" | "stale_attempt";
  event_id?: string;
  status?: string;
  next_attempt_at?: string;
}

export interface WebhookWorkerDeps {
  claimDueEvents: (params: {
    batchSize: number;
    staleLockSeconds: number;
    eventId?: string | null;
  }) => Promise<WebhookEvent[]>;
  recordAttempt: (
    params: RecordWebhookAttemptInput
  ) => Promise<RecordWebhookAttemptOutput>;
  /** Optional injection point for unit tests; production uses pinnedHttpPost. */
  fetchImpl?: typeof fetch;
  /** Optional injection point for DNS resolution tests. */
  dnsLookupImpl?: DnsLookupFn;
  webhookUrl?: string;
  webhookSecret?: string;
  nodeEnv?: string;
  timeoutMs?: number;
  batchDeadlineMs?: number;
  concurrency?: number;
  nowMs?: () => number;
}

export interface WebhookBatchResult {
  configured: boolean;
  config_error?: string;
  claimed: number;
  delivered: number;
  retried: number;
  dead_lettered: number;
  deferred: number;
  fenced_out: number;
  worker_errors: number;
}

/**
 * Strips URL brackets around IPv6 literals (Node's `new URL("https://[::1]/")`
 * returns `hostname = "[::1]"`, for which `net.isIP()` returns 0).
 */
export function stripIpv6Brackets(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  if (lower.startsWith("[") && lower.endsWith("]")) {
    return lower.slice(1, -1);
  }
  return lower;
}

/**
 * Expands any valid IPv6 literal into 8 numeric 16-bit hextets so CIDR/range
 * checks cannot be bypassed by compression or hex-encoded IPv4-mapped forms.
 */
function expandIpv6ToHextets(raw: string): number[] | null {
  const zoneStripped = stripIpv6Brackets(raw).split("%")[0];
  if (!zoneStripped) return null;

  let normalized = zoneStripped;
  const lastColon = normalized.lastIndexOf(":");
  if (normalized.includes(".") && lastColon !== -1) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map(Number);
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${h1}:${h2}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1]
      ? halves[1].split(":").filter(Boolean)
      : [];

  let parts: string[];
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    parts = left;
  } else {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    parts = [
      ...left,
      ...Array.from({ length: missing }, () => "0"),
      ...right,
    ];
  }

  const nums = parts.map((p) => Number.parseInt(p, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) {
    return null;
  }
  return nums;
}

/**
 * Checks whether a single IPv4 address belongs to a private, loopback,
 * link-local, metadata, CGNAT, multicast, benchmarking, documentation, or
 * reserved range.
 */
export function isPrivateOrReservedIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return true;
  const [a, b, c] = ip.split(".").map(Number);

  if (a === 0) return true; // 0.0.0.0/8 (this network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / cloud metadata)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  return false;
}

/**
 * Checks whether a single IPv4 or IPv6 address (bracketed or unbracketed) is
 * private, loopback, link-local, multicast, IPv4-mapped private, or reserved.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripIpv6Brackets(rawIp);
  const version = isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version !== 6) {
    return true;
  }

  const h = expandIpv6ToHextets(ip);
  if (!h) return true;

  // ::/128 (unspecified) and ::1/128 (loopback)
  const firstSixZero =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  if (firstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (firstSixZero) {
    const v4 = `${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`;
    return isPrivateOrReservedIpv4(v4) || true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6, both dotted and hex forms)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0xffff
  ) {
    const v4 = `${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`;
    return isPrivateOrReservedIpv4(v4);
  }

  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64 translation)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] <= 1) {
    return true;
  }

  // fc00::/7 (Unique Local Address: fc00–fdff)
  if ((h[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-local: fe80–febf)
  if ((h[0] & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (Multicast)
  if ((h[0] & 0xff00) === 0xff00) return true;

  // 2001:db8::/32 (Documentation)
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

  return false;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const bare = stripIpv6Brackets(hostname);
  if (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal")
  ) {
    return true;
  }

  if (isIP(bare) !== 0) {
    return isPrivateOrReservedIp(bare);
  }

  return false;
}

/**
 * Removes query strings, fragments, and embedded credentials so webhook tokens
 * passed in query parameters are never stored in `webhook_attempts.request_url`.
 */
export function redactWebhookUrlForStorage(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

/**
 * Validates webhook URL syntax, scheme, credentials, and literal host/IP rules.
 */
export function validateWebhookDestinationUrl(
  rawUrl: string | undefined,
  nodeEnvOverride?: string
): { ok: true; url: string; parsed: URL } | { ok: false; error: string } {
  const trimmed = rawUrl?.trim();
  if (!trimmed || trimmed.startsWith("YOUR_") || trimmed.startsWith("PASTE_")) {
    return { ok: false, error: "QUALIFIED_WEBHOOK_URL is not configured." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "QUALIFIED_WEBHOOK_URL is not a valid URL." };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "QUALIFIED_WEBHOOK_URL must not contain embedded credentials.",
    };
  }

  const env = nodeEnvOverride ?? process.env.NODE_ENV;
  if (env === "production") {
    if (parsed.protocol !== "https:") {
      return {
        ok: false,
        error: "QUALIFIED_WEBHOOK_URL must use HTTPS in production.",
      };
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return {
        ok: false,
        error:
          "QUALIFIED_WEBHOOK_URL must not target a private, loopback, or reserved host in production.",
      };
    }
  } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "QUALIFIED_WEBHOOK_URL must use HTTP or HTTPS.",
    };
  }

  return { ok: true, url: parsed.toString(), parsed };
}

async function defaultDnsLookup(hostname: string): Promise<ResolvedAddress[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records
    .filter((r) => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family as 4 | 6 }));
}

/**
 * Resolves ALL A/AAAA records for the destination host and rejects if ANY
 * returned address is private, loopback, link-local, multicast, or reserved.
 * Returns the validated address to be pinned at socket connection time.
 */
export async function resolveAndPinWebhookAddress(
  parsed: URL,
  options: { nodeEnv?: string; dnsLookupImpl?: DnsLookupFn } = {}
): Promise<
  { ok: true; pinned: ResolvedAddress } | { ok: false; error: string }
> {
  const env = options.nodeEnv ?? process.env.NODE_ENV;
  const bareHost = stripIpv6Brackets(parsed.hostname);
  const ipVersion = isIP(bareHost);

  if (ipVersion === 4 || ipVersion === 6) {
    if (env === "production" && isPrivateOrReservedIp(bareHost)) {
      return {
        ok: false,
        error: "Webhook destination IP is private or reserved.",
      };
    }
    return { ok: true, pinned: { address: bareHost, family: ipVersion } };
  }

  const lookupFn = options.dnsLookupImpl ?? defaultDnsLookup;
  let records: ResolvedAddress[];
  try {
    records = await lookupFn(bareHost);
  } catch {
    return {
      ok: false,
      error: "Failed to resolve webhook destination hostname.",
    };
  }

  if (records.length === 0) {
    return {
      ok: false,
      error: "Webhook destination hostname returned no DNS records.",
    };
  }

  if (env === "production") {
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        return {
          ok: false,
          error:
            "Webhook destination hostname resolved to a private or reserved IP address.",
        };
      }
    }
  }

  return { ok: true, pinned: records[0] };
}

/**
 * Reads up to `maxBytes` from a Web Fetch Response stream and immediately
 * cancels any remaining bytes so oversized responses cannot exhaust memory.
 */
export async function readResponseBodyLimited(
  response: Response,
  maxBytes = WEBHOOK_MAX_RESPONSE_BYTES
): Promise<string | null> {
  if (!response.body) {
    return null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - totalBytes;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }

    if (totalBytes >= maxBytes) {
      await reader.cancel().catch(() => undefined);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return null;
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(merged);
  return text ? text.slice(0, WEBHOOK_MAX_RESPONSE_CHARS) : null;
}

export interface PinnedPostResult {
  status: number;
  retryAfterHeader: string | null;
  bodyText: string | null;
}

/**
 * Sends an HTTP(S) POST with connection-time IP pinning using Node's native
 * `node:http`/`node:https` modules. Prevents DNS rebinding (TOCTOU) while
 * preserving the original `Host` header, TLS SNI `servername`, and full X.509
 * certificate hostname verification. Caps response reading at `maxResponseBytes`.
 */
export async function pinnedHttpPost(params: {
  parsedUrl: URL;
  pinned: ResolvedAddress;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxResponseBytes?: number;
}): Promise<PinnedPostResult> {
  const { parsedUrl, pinned, headers, body, timeoutMs } = params;
  const maxBytes = params.maxResponseBytes ?? WEBHOOK_MAX_RESPONSE_BYTES;
  const isHttps = parsedUrl.protocol === "https:";
  const transport = isHttps ? https : http;
  const bareHost = stripIpv6Brackets(parsedUrl.hostname);
  const bodyBuf = Buffer.from(body, "utf8");

  return new Promise<PinnedPostResult>((resolve, reject) => {
    let settled = false;
    const settleResolve = (value: PinnedPostResult) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const requestOptions: https.RequestOptions = {
      protocol: parsedUrl.protocol,
      hostname: bareHost,
      port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: "POST",
      headers: {
        ...headers,
        Host: parsedUrl.host,
        "Content-Length": String(bodyBuf.byteLength),
      },
      servername: isIP(bareHost) ? undefined : bareHost,
      rejectUnauthorized: true,
      // Pin the TCP socket to the pre-validated IP address without invoking DNS again.
      lookup: (_host, opts, callback) => {
        if (typeof opts === "object" && opts && opts.all) {
          callback(null, [{ address: pinned.address, family: pinned.family }]);
          return;
        }
        callback(null, pinned.address, pinned.family);
      },
    };

    const req = transport.request(requestOptions, (res) => {
      const status = res.statusCode ?? 0;
      const retryAfterRaw = res.headers["retry-after"];
      const retryAfterHeader = Array.isArray(retryAfterRaw)
        ? retryAfterRaw[0] ?? null
        : retryAfterRaw ?? null;

      // Never follow redirects (SSRF defense).
      if (status >= 300 && status < 400) {
        res.destroy();
        settleResolve({ status, retryAfterHeader, bodyText: null });
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      const finishBody = () => {
        if (totalBytes === 0) {
          settleResolve({ status, retryAfterHeader, bodyText: null });
          return;
        }
        const text = Buffer.concat(chunks, totalBytes).toString("utf8");
        settleResolve({
          status,
          retryAfterHeader,
          bodyText: text ? text.slice(0, WEBHOOK_MAX_RESPONSE_CHARS) : null,
        });
      };

      res.on("data", (chunk: Buffer) => {
        if (totalBytes >= maxBytes) {
          res.destroy();
          finishBody();
          return;
        }
        const remaining = maxBytes - totalBytes;
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          totalBytes += remaining;
          res.destroy();
          finishBody();
          return;
        }
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
      });

      res.on("end", finishBody);
      res.on("close", finishBody);
      res.on("error", () => finishBody());
    });

    req.setTimeout(timeoutMs, () => {
      const abortErr = new Error(`Request timed out after ${timeoutMs}ms`);
      abortErr.name = "AbortError";
      req.destroy(abortErr);
    });

    req.on("error", (err) => {
      settleReject(err);
    });

    req.write(bodyBuf);
    req.end();
  });
}

/**
 * Constructs an allow-listed outbound JSON payload from a stored outbox event.
 */
export function buildSafeWebhookPayload(
  event: WebhookEvent
): Record<string, unknown> {
  const raw = (event.payload ?? {}) as Record<string, unknown>;
  const rawLead =
    raw.lead && typeof raw.lead === "object"
      ? (raw.lead as Record<string, unknown>)
      : {};

  return {
    event_id: event.id,
    event_type: event.event_type,
    idempotency_key: event.idempotency_key,
    occurred_at:
      typeof raw.occurred_at === "string" ? raw.occurred_at : event.created_at,
    qualification_number:
      typeof raw.qualification_number === "number"
        ? raw.qualification_number
        : null,
    previous_status:
      typeof raw.previous_status === "string" ? raw.previous_status : null,
    lead: {
      id: typeof rawLead.id === "string" ? rawLead.id : event.lead_id,
      full_name: typeof rawLead.full_name === "string" ? rawLead.full_name : "",
      email: typeof rawLead.email === "string" ? rawLead.email : "",
      phone: typeof rawLead.phone === "string" ? rawLead.phone : "",
      company_name:
        typeof rawLead.company_name === "string" ? rawLead.company_name : "",
      budget_tier:
        typeof rawLead.budget_tier === "string" ? rawLead.budget_tier : "",
      status: typeof rawLead.status === "string" ? rawLead.status : "qualified",
      submission_count:
        typeof rawLead.submission_count === "number"
          ? rawLead.submission_count
          : 1,
      first_submitted_at:
        typeof rawLead.first_submitted_at === "string"
          ? rawLead.first_submitted_at
          : null,
      last_submitted_at:
        typeof rawLead.last_submitted_at === "string"
          ? rawLead.last_submitted_at
          : null,
    },
  };
}

/**
 * Signs an outbound webhook body using HMAC-SHA256 (`timestamp.rawBody`).
 */
export function signWebhookPayload(
  rawBody: string,
  timestampSeconds: string,
  secret: string
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

/**
 * Classifies HTTP response status codes:
 * - 2xx: delivered
 * - 408, 429, 5xx: retryable
 * - Other 4xx: permanent -> dead_letter
 */
export function classifyWebhookHttpStatus(status: number): {
  succeeded: boolean;
  forceDeadLetter: boolean;
} {
  if (status >= 200 && status < 300) {
    return { succeeded: true, forceDeadLetter: false };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { succeeded: false, forceDeadLetter: false };
  }
  if (status >= 400 && status < 500) {
    return { succeeded: false, forceDeadLetter: true };
  }
  return { succeeded: false, forceDeadLetter: false };
}

/**
 * Parses a numeric `Retry-After` header (seconds) and clamps it to [5, 3600].
 */
export function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds)) return null;
  return Math.max(5, Math.min(3600, Math.floor(seconds)));
}

/**
 * Claims due events via `claim_due_webhook_events`, pins DNS resolution at
 * socket connect time, delivers with bounded concurrency & batch deadline,
 * streams at most 4 KB of response body, redacts URL query strings before
 * recording attempts, and preserves DB fencing/retry semantics.
 */
export async function runWebhookWorkerBatch(
  deps: WebhookWorkerDeps,
  options: { batchSize?: number; eventId?: string | null } = {}
): Promise<WebhookBatchResult> {
  const nodeEnv = deps.nodeEnv ?? process.env.NODE_ENV;
  const urlCheck = validateWebhookDestinationUrl(
    deps.webhookUrl ?? process.env.QUALIFIED_WEBHOOK_URL,
    nodeEnv
  );

  if (!urlCheck.ok) {
    console.warn("[webhook-worker] Skipping delivery:", urlCheck.error);
    return {
      configured: false,
      config_error: urlCheck.error,
      claimed: 0,
      delivered: 0,
      retried: 0,
      dead_lettered: 0,
      deferred: 0,
      fenced_out: 0,
      worker_errors: 0,
    };
  }

  // Validate DNS records & pin IP before claiming any events so a blocked
  // destination never churns event attempt counts unnecessarily.
  let pinnedAddress: ResolvedAddress | null = null;
  if (!deps.fetchImpl || deps.dnsLookupImpl) {
    const dnsCheck = await resolveAndPinWebhookAddress(urlCheck.parsed, {
      nodeEnv,
      dnsLookupImpl: deps.dnsLookupImpl,
    });
    if (!dnsCheck.ok) {
      console.warn("[webhook-worker] Destination blocked:", dnsCheck.error);
      return {
        configured: false,
        config_error: dnsCheck.error,
        claimed: 0,
        delivered: 0,
        retried: 0,
        dead_lettered: 0,
        deferred: 0,
        fenced_out: 0,
        worker_errors: 0,
      };
    }
    pinnedAddress = dnsCheck.pinned;
  }

  const storedRequestUrl = redactWebhookUrlForStorage(urlCheck.url);
  const signingSecret = (
    deps.webhookSecret ?? process.env.QUALIFIED_WEBHOOK_SECRET
  )?.trim();
  const timeoutMs = deps.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const deadlineMs = deps.batchDeadlineMs ?? WEBHOOK_BATCH_DEADLINE_MS;
  const concurrency = Math.max(
    1,
    Math.min(WEBHOOK_MAX_CONCURRENCY, deps.concurrency ?? WEBHOOK_MAX_CONCURRENCY)
  );
  const nowFn = deps.nowMs ?? Date.now;
  const batchStartMs = nowFn();

  const batchSize = Math.max(
    1,
    Math.min(
      WEBHOOK_MAX_BATCH_SIZE,
      options.batchSize ?? WEBHOOK_DEFAULT_BATCH_SIZE
    )
  );

  const claimedEvents = await deps.claimDueEvents({
    batchSize,
    staleLockSeconds: WEBHOOK_STALE_LOCK_SECONDS,
    eventId: options.eventId ?? null,
  });

  const summary: WebhookBatchResult = {
    configured: true,
    claimed: claimedEvents.length,
    delivered: 0,
    retried: 0,
    dead_lettered: 0,
    deferred: 0,
    fenced_out: 0,
    worker_errors: 0,
  };

  const deliverSingle = async (event: WebhookEvent): Promise<void> => {
    const startMs = nowFn();

    // Respect batch execution deadline: release unstarted events promptly
    // instead of leaving them stuck in 'processing' until the 300s stale lock.
    if (startMs - batchStartMs >= deadlineMs) {
      try {
        const deferOutcome = await deps.recordAttempt({
          eventId: event.id,
          attemptNumber: event.attempt_count,
          requestUrl: storedRequestUrl,
          succeeded: false,
          httpStatus: null,
          responseBody: null,
          errorMessage: "Deferred: batch execution deadline reached",
          durationMs: 0,
          retryDelaySeconds: 5,
          forceDeadLetter: false,
        });
        if (!deferOutcome.applied) {
          summary.fenced_out += 1;
        } else {
          summary.deferred += 1;
        }
      } catch (err) {
        summary.worker_errors += 1;
        console.error(
          `[webhook-worker] Failed to defer event=${event.id}:`,
          err instanceof Error ? err.name : "unknown_error"
        );
      }
      return;
    }

    const body = JSON.stringify(buildSafeWebhookPayload(event));
    const timestampSeconds = String(Math.floor(startMs / 1000));

    const requestHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": event.idempotency_key,
      "X-LeadDesk-Event": event.event_type,
      "X-LeadDesk-Event-Id": event.id,
      "X-LeadDesk-Timestamp": timestampSeconds,
      "User-Agent": "LeadDesk-Webhook/1.0",
    };

    if (
      signingSecret &&
      signingSecret.length > 0 &&
      !signingSecret.startsWith("YOUR_")
    ) {
      requestHeaders["X-LeadDesk-Signature"] = signWebhookPayload(
        body,
        timestampSeconds,
        signingSecret
      );
    }

    let succeeded = false;
    let forceDeadLetter = false;
    let httpStatus: number | null = null;
    let responseBody: string | null = null;
    let errorMessage: string | null = null;
    let retryDelaySeconds: number | null = null;

    try {
      let status: number;
      let retryAfterHeader: string | null = null;
      let bodyText: string | null = null;

      if (deps.fetchImpl) {
        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await deps.fetchImpl(urlCheck.url, {
            method: "POST",
            headers: requestHeaders,
            body,
            signal: controller.signal,
            redirect: "manual",
          });
          status = response.status;
          retryAfterHeader = response.headers.get("retry-after");
          if (status >= 300 && status < 400) {
            await response.body?.cancel().catch(() => undefined);
          } else {
            bodyText = await readResponseBodyLimited(
              response,
              WEBHOOK_MAX_RESPONSE_BYTES
            );
          }
        } finally {
          clearTimeout(timeoutHandle);
        }
      } else {
        const pinnedResult = await pinnedHttpPost({
          parsedUrl: urlCheck.parsed,
          pinned: pinnedAddress!,
          headers: requestHeaders,
          body,
          timeoutMs,
          maxResponseBytes: WEBHOOK_MAX_RESPONSE_BYTES,
        });
        status = pinnedResult.status;
        retryAfterHeader = pinnedResult.retryAfterHeader;
        bodyText = pinnedResult.bodyText;
      }

      httpStatus = status;
      const classification = classifyWebhookHttpStatus(status);
      succeeded = classification.succeeded;
      forceDeadLetter = classification.forceDeadLetter;

      if (status >= 300 && status < 400) {
        succeeded = false;
        forceDeadLetter = true;
        errorMessage = `Unexpected redirect HTTP ${status} (redirects are disabled)`;
      } else {
        responseBody = bodyText;
        if (!succeeded) {
          errorMessage = `HTTP ${status}`;
          if (status === 429) {
            retryDelaySeconds = parseRetryAfterSeconds(retryAfterHeader);
          }
        }
      }
    } catch (err) {
      succeeded = false;
      forceDeadLetter = false;
      if (err instanceof Error && err.name === "AbortError") {
        errorMessage = `Request timed out after ${timeoutMs}ms`;
      } else {
        errorMessage =
          err instanceof Error
            ? `Network error: ${err.name}`
            : "Network error during webhook delivery";
      }
    }

    const durationMs = Math.max(0, nowFn() - startMs);

    try {
      const recordOutcome = await deps.recordAttempt({
        eventId: event.id,
        attemptNumber: event.attempt_count,
        requestUrl: storedRequestUrl,
        succeeded,
        httpStatus,
        responseBody,
        errorMessage,
        durationMs,
        retryDelaySeconds,
        forceDeadLetter,
      });

      if (!recordOutcome.applied) {
        summary.fenced_out += 1;
      } else if (recordOutcome.status === "delivered") {
        summary.delivered += 1;
      } else if (recordOutcome.status === "dead_letter") {
        summary.dead_lettered += 1;
      } else {
        summary.retried += 1;
      }

      console.info(
        `[webhook-worker] event=${event.id} attempt=${event.attempt_count} http=${httpStatus ?? "none"} durationMs=${durationMs} outcome=${recordOutcome.applied ? recordOutcome.status : recordOutcome.reason ?? "ignored"}`
      );
    } catch (err) {
      summary.worker_errors += 1;
      console.error(
        `[webhook-worker] Failed to record attempt for event=${event.id}:`,
        err instanceof Error ? err.name : "unknown_error"
      );
    }
  };

  // Bounded concurrency worker pool (max `concurrency` in-flight deliveries).
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, claimedEvents.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const current = nextIndex++;
      if (current >= claimedEvents.length) break;
      await deliverSingle(claimedEvents[current]);
    }
  });
  await Promise.all(workers);

  return summary;
}
