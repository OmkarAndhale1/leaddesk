import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";

/**
 * Shared fallback rate-limit bucket identifier used when no trustworthy client
 * IP header is present (for example, direct local development without a proxy).
 */
export const FALLBACK_IP_BUCKET_KEY = "fallback_unknown";

// Ephemeral fallback key generated per process ONLY for non-production runs
// where IP_HASH_SECRET has not been configured yet.
let devEphemeralSecret: string | null = null;

function getDevFallbackSecret(): string {
  if (!devEphemeralSecret) {
    devEphemeralSecret = randomBytes(32).toString("hex");
  }
  return devEphemeralSecret;
}

/**
 * Expands a valid IPv6 literal into its 8 lowercase 4-hex-digit hextets.
 * Returns null if the input cannot be expanded cleanly.
 */
function expandIpv6(raw: string): string[] | null {
  const zoneStripped = raw.split("%")[0].toLowerCase();
  if (!zoneStripped) return null;

  // Handle embedded IPv4 suffix (e.g. 2001:db8::192.0.2.1) by converting to two hextets.
  let normalized = zoneStripped;
  const lastColon = normalized.lastIndexOf(":");
  if (normalized.includes(".") && lastColon !== -1) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map((n) => Number(n));
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${h1}:${h2}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];

  if (halves.length === 1) {
    if (left.length !== 8) return null;
    return left.map((h) => h.padStart(4, "0"));
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [
    ...left.map((h) => h.padStart(4, "0")),
    ...Array.from({ length: missing }, () => "0000"),
    ...right.map((h) => h.padStart(4, "0")),
  ];
}

/**
 * Validates and normalizes an IP address:
 * - Strips IPv4-mapped IPv6 prefixes (`::ffff:1.2.3.4` -> `1.2.3.4`).
 * - Normalizes IPv6 addresses to their `/64` prefix so rotating host bits
 *   inside an allocated subnet cannot bypass rate limiting.
 * - Returns null for invalid strings.
 */
export function normalizeClientIp(raw: string): string | null {
  const candidate = raw.trim();
  if (!candidate) return null;

  const version = isIP(candidate);
  if (version === 4) {
    return candidate;
  }

  if (version === 6) {
    const lower = candidate.toLowerCase();
    // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:203.0.113.5).
    const mappedMatch = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedMatch && isIP(mappedMatch[1]) === 4) {
      return mappedMatch[1];
    }

    const hextets = expandIpv6(lower);
    if (!hextets) return null;

    // Group IPv6 clients by /64 subnet prefix.
    return `${hextets.slice(0, 4).join(":")}::/64`;
  }

  return null;
}

/**
 * Extracts a client IP strictly from trusted proxy headers set by Vercel's
 * edge network (`x-vercel-forwarded-for`, then `x-real-ip`).
 *
 * Intentionally does NOT trust generic client-modifiable headers such as
 * `x-forwarded-for` or `cf-connecting-ip`.
 */
export function extractTrustedClientIp(headers: Headers): string | null {
  const vercelForwarded = headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const firstHop = vercelForwarded.split(",")[0]?.trim();
    if (firstHop) {
      const normalized = normalizeClientIp(firstHop);
      if (normalized) return normalized;
    }
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const candidate = realIp.split(",")[0]?.trim();
    if (candidate) {
      const normalized = normalizeClientIp(candidate);
      if (normalized) return normalized;
    }
  }

  return null;
}

/**
 * Hashes a normalized IP address using HMAC-SHA256 with `IP_HASH_SECRET`.
 * Using keyed HMAC instead of plain SHA-256 prevents rainbow-table reversal
 * across the IPv4 address space.
 */
export function hashClientIp(
  normalizedIp: string,
  secretOverride?: string
): string {
  const secret = (secretOverride ?? process.env.IP_HASH_SECRET)?.trim();

  if (secret && secret.length > 0) {
    return createHmac("sha256", secret)
      .update(normalizedIp, "utf8")
      .digest("hex");
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("IP_HASH_SECRET must be configured in production.");
  }

  return createHmac("sha256", getDevFallbackSecret())
    .update(normalizedIp, "utf8")
    .digest("hex");
}

export interface ClientIpIdentity {
  /** Normalized IP (null when no trustworthy header exists). */
  normalizedIp: string | null;
  /** 64-char hex HMAC-SHA256 hash stored on leads/enquiry_messages, or null. */
  ipHash: string | null;
  /** Rate-limit bucket key scoped to `scope`. Always non-empty. */
  rateLimitBucket: string;
  /** True when the shared fallback bucket is being used. */
  usedFallbackBucket: boolean;
}

/**
 * Resolves a request's privacy-preserving IP hash and rate-limit bucket key.
 * Always falls back to a shared rate-limited bucket when no trusted IP exists
 * so rate limiting is never skipped.
 */
export function resolveClientIpIdentity(
  headers: Headers,
  scope = "lead_submit",
  secretOverride?: string
): ClientIpIdentity {
  const normalizedIp = extractTrustedClientIp(headers);
  if (!normalizedIp) {
    return {
      normalizedIp: null,
      ipHash: null,
      rateLimitBucket: `${scope}:${FALLBACK_IP_BUCKET_KEY}`,
      usedFallbackBucket: true,
    };
  }

  const ipHash = hashClientIp(normalizedIp, secretOverride);
  return {
    normalizedIp,
    ipHash,
    rateLimitBucket: `${scope}:${ipHash}`,
    usedFallbackBucket: false,
  };
}
