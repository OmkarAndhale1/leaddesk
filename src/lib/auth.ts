import { resolveClientIpIdentity } from "@/lib/client-ip";
import {
  generateOpaqueToken,
  isSupportedPasswordHashFormat,
  safeEqualStrings,
  sha256Hex,
  verifyPassword,
} from "@/lib/password";
import type { RateLimitResult } from "@/lib/types";
import { adminLoginSchema } from "@/lib/validation";

export const ADMIN_SESSION_COOKIE_NAME = "leaddesk_admin_session";
export const CSRF_HEADER_NAME = "x-csrf-token";

export const ADMIN_LOGIN_MAX_ATTEMPTS = 5;
export const ADMIN_LOGIN_WINDOW_SECONDS = 900; // 15 minutes

export const DEFAULT_SESSION_TTL_HOURS = 24;
export const MIN_SESSION_TTL_HOURS = 1;
export const MAX_SESSION_TTL_HOURS = 168; // 7 days

export const MAX_LOGIN_BODY_BYTES = 4 * 1024; // 4 KB
export const SESSION_LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes

export interface AdminSessionRecord {
  id: string;
  token_hash: string;
  csrf_token: string;
  ip_hash: string | null;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "strict";
  path: "/";
  maxAge: number;
}

export interface AdminAuthDeps {
  checkRateLimit: (params: {
    bucketKey: string;
    maxHits: number;
    windowSeconds: number;
  }) => Promise<RateLimitResult>;
  createSession: (params: {
    tokenHash: string;
    csrfToken: string;
    ipHash: string | null;
    userAgent: string | null;
    expiresAt: string;
  }) => Promise<{ id: string; expires_at: string }>;
  findSessionByTokenHash: (
    tokenHash: string
  ) => Promise<AdminSessionRecord | null>;
  touchSessionLastSeen: (sessionId: string) => Promise<void>;
  revokeSessionByTokenHash: (tokenHash: string) => Promise<void>;
  adminPasswordHash?: string;
  ipHashSecret?: string;
  sessionTtlHours?: number;
  appUrl?: string;
  nodeEnv?: string;
  nowMs?: () => number;
}

export function getSessionTtlHours(rawOverride?: number | string): number {
  const raw = rawOverride ?? process.env.ADMIN_SESSION_TTL_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_SESSION_TTL_HOURS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_SESSION_TTL_HOURS;
  }
  return Math.max(
    MIN_SESSION_TTL_HOURS,
    Math.min(MAX_SESSION_TTL_HOURS, Math.floor(parsed))
  );
}

export function getSessionCookieOptions(
  maxAgeSeconds: number,
  nodeEnvOverride?: string
): CookieOptions {
  const env = nodeEnvOverride ?? process.env.NODE_ENV;
  return {
    httpOnly: true,
    secure: env === "production",
    sameSite: "strict",
    path: "/",
    maxAge: Math.max(0, Math.floor(maxAgeSeconds)),
  };
}

export function getClearSessionCookieOptions(
  nodeEnvOverride?: string
): CookieOptions {
  return getSessionCookieOptions(0, nodeEnvOverride);
}

/**
 * Checks whether a candidate opaque session token matches the expected length
 * and base64url alphabet before hashing or querying `admin_sessions`.
 */
export function isValidSessionTokenFormat(
  value: string | null | undefined
): value is string {
  if (!value) return false;
  return (
    value.length >= 20 &&
    value.length <= 256 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

/**
 * Extracts and validates the opaque session token from a raw Cookie header.
 */
export function extractSessionTokenFromCookieHeader(
  cookieHeader: string | null
): string | null {
  if (!cookieHeader) return null;

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) continue;
    const name = pair.slice(0, eqIndex).trim();
    if (name !== ADMIN_SESSION_COOKIE_NAME) continue;

    const rawValue = pair.slice(eqIndex + 1).trim();
    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      return null;
    }

    if (!isValidSessionTokenFormat(decoded)) {
      return null;
    }
    return decoded;
  }

  return null;
}

/**
 * Returns true only for exact `localhost` or `127.0.0.1` hostnames (with an
 * optional valid port). Rejects prefix spoofing such as `localhost.attacker.com`.
 */
function isExactLocalHost(rawHost: string): boolean {
  try {
    const parsed = new URL(`http://${rawHost}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

function safeOriginFromUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Verifies that a state-changing request originates from the same origin as
 * this application using `Origin` (preferred) or `Referer` headers.
 * Fails closed when neither header is present.
 */
export function verifySameOrigin(
  headers: Headers,
  appUrlOverride?: string,
  nodeEnvOverride?: string
): boolean {
  const originHeader = headers.get("origin");
  const refererHeader = headers.get("referer");
  const requestOrigin =
    safeOriginFromUrl(originHeader) ?? safeOriginFromUrl(refererHeader);

  if (!requestOrigin) {
    return false;
  }

  const env = nodeEnvOverride ?? process.env.NODE_ENV;
  const allowedOrigins = new Set<string>();

  const configuredOrigin = safeOriginFromUrl(
    appUrlOverride ?? process.env.APP_URL
  );
  if (configuredOrigin) {
    allowedOrigins.add(configuredOrigin);
  }

  const forwardedHost = headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || headers.get("host")?.trim();
  if (host) {
    const protoHeader = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    if (env === "production") {
      allowedOrigins.add(`https://${host}`);
      if (protoHeader === "http" && isExactLocalHost(host)) {
        allowedOrigins.add(`http://${host}`);
      }
    } else {
      const proto = protoHeader === "https" ? "https" : "http";
      allowedOrigins.add(`${proto}://${host}`);
      allowedOrigins.add(`http://${host}`);
      allowedOrigins.add(`https://${host}`);
    }
  }

  return allowedOrigins.has(requestOrigin);
}

/**
 * Constant-time check comparing the `x-csrf-token` header against the
 * authenticated session's CSRF synchronizer token.
 */
export function verifyCsrfHeader(
  expectedCsrfToken: string,
  headers: Headers
): boolean {
  const provided = headers.get(CSRF_HEADER_NAME)?.trim();
  if (!provided || !expectedCsrfToken) {
    return false;
  }
  return safeEqualStrings(provided, expectedCsrfToken);
}

export interface LoginOutcome {
  status: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  /** Populated ONLY on status 200; must go exclusively into Set-Cookie. */
  sessionCookie?: {
    value: string;
    options: CookieOptions;
  };
}

/**
 * Authenticates the admin password, enforces rate limiting, creates a random
 * opaque session token, and stores ONLY its SHA-256 hash in admin_sessions.
 */
export async function authenticateAdminLogin(
  rawBody: Record<string, unknown>,
  headers: Headers,
  deps: AdminAuthDeps
): Promise<LoginOutcome> {
  if (!verifySameOrigin(headers, deps.appUrl, deps.nodeEnv)) {
    return {
      status: 403,
      body: {
        error: "Cross-origin login request rejected.",
        code: "csrf_origin_mismatch",
      },
    };
  }

  let ipIdentity;
  try {
    ipIdentity = resolveClientIpIdentity(
      headers,
      "admin_login",
      deps.ipHashSecret
    );
  } catch {
    console.error("[admin-auth] IP hashing configuration error");
    return {
      status: 500,
      body: {
        error: "Authentication is temporarily unavailable.",
        code: "server_config_error",
      },
    };
  }

  let rateLimit: RateLimitResult;
  try {
    rateLimit = await deps.checkRateLimit({
      bucketKey: ipIdentity.rateLimitBucket,
      maxHits: ADMIN_LOGIN_MAX_ATTEMPTS,
      windowSeconds: ADMIN_LOGIN_WINDOW_SECONDS,
    });
  } catch (err) {
    console.error(
      "[admin-auth] Login rate limit RPC failed:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return {
      status: 500,
      body: {
        error: "Authentication is temporarily unavailable.",
        code: "internal_error",
      },
    };
  }

  if (!rateLimit.allowed) {
    const retryAfter = Math.max(1, rateLimit.retry_after_seconds || 60);
    return {
      status: 429,
      headers: { "Retry-After": String(retryAfter) },
      body: {
        error: "Too many login attempts. Please wait before trying again.",
        code: "rate_limited",
        retry_after_seconds: retryAfter,
      },
    };
  }

  const parsed = adminLoginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "Please enter your password.",
        code: "validation_error",
      },
    };
  }

  const storedHash = (
    deps.adminPasswordHash ?? process.env.ADMIN_PASSWORD_HASH
  )?.trim();

  if (!isSupportedPasswordHashFormat(storedHash)) {
    console.error("[admin-auth] ADMIN_PASSWORD_HASH is missing or malformed");
    return {
      status: 500,
      body: {
        error: "Authentication is temporarily unavailable.",
        code: "server_config_error",
      },
    };
  }

  const passwordValid = await verifyPassword(parsed.data.password, storedHash!);
  if (!passwordValid) {
    return {
      status: 401,
      body: {
        error: "Invalid credentials.",
        code: "invalid_credentials",
      },
    };
  }

  const now = (deps.nowMs ?? Date.now)();
  const ttlHours = getSessionTtlHours(deps.sessionTtlHours);
  const ttlSeconds = ttlHours * 3600;
  const expiresAtIso = new Date(now + ttlSeconds * 1000).toISOString();

  const rawSessionToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawSessionToken);
  const csrfToken = generateOpaqueToken(32);
  const rawUa = headers.get("user-agent")?.trim();
  const userAgent = rawUa ? rawUa.slice(0, 512) : null;

  let created: { id: string; expires_at: string };
  try {
    created = await deps.createSession({
      tokenHash,
      csrfToken,
      ipHash: ipIdentity.ipHash,
      userAgent,
      expiresAt: expiresAtIso,
    });
  } catch (err) {
    console.error(
      "[admin-auth] Failed to create admin session:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return {
      status: 500,
      body: {
        error: "Authentication is temporarily unavailable.",
        code: "internal_error",
      },
    };
  }

  return {
    status: 200,
    sessionCookie: {
      value: rawSessionToken,
      options: getSessionCookieOptions(ttlSeconds, deps.nodeEnv),
    },
    body: {
      authenticated: true,
      csrf_token: csrfToken,
      expires_at: created.expires_at,
    },
  };
}

export type SessionCheckResult =
  | { valid: true; session: AdminSessionRecord }
  | {
      valid: false;
      reason:
        | "missing_cookie"
        | "invalid_session"
        | "revoked_session"
        | "expired_session";
    };

/**
 * Verifies a session token against `admin_sessions`. Rejects missing,
 * malformed, unknown, revoked, and expired sessions.
 */
export async function verifyAdminSessionToken(
  rawToken: string | null,
  deps: Pick<
    AdminAuthDeps,
    "findSessionByTokenHash" | "touchSessionLastSeen" | "nowMs"
  >
): Promise<SessionCheckResult> {
  if (!rawToken) {
    return { valid: false, reason: "missing_cookie" };
  }

  const tokenHash = sha256Hex(rawToken);
  const session = await deps.findSessionByTokenHash(tokenHash);
  if (!session) {
    return { valid: false, reason: "invalid_session" };
  }

  if (session.revoked_at !== null) {
    return { valid: false, reason: "revoked_session" };
  }

  const now = (deps.nowMs ?? Date.now)();
  if (new Date(session.expires_at).getTime() <= now) {
    return { valid: false, reason: "expired_session" };
  }

  // Throttle activity telemetry updates to avoid write amplification on every
  // authenticated request (only write when stale by > 5 minutes).
  const lastSeenMs = Date.parse(session.last_seen_at);
  if (
    !Number.isFinite(lastSeenMs) ||
    now - lastSeenMs > SESSION_LAST_SEEN_THROTTLE_MS
  ) {
    await deps.touchSessionLastSeen(session.id).catch(() => undefined);
  }

  return { valid: true, session };
}

export type AdminRequestAuthResult =
  | { authorized: true; session: AdminSessionRecord }
  | {
      authorized: false;
      status: 401 | 403;
      body: { error: string; code: string };
    };

/**
 * Reusable authorization + CSRF guard for all protected admin API routes.
 */
export async function authorizeAdminRequest(
  headers: Headers,
  deps: Pick<
    AdminAuthDeps,
    "findSessionByTokenHash" | "touchSessionLastSeen" | "appUrl" | "nodeEnv" | "nowMs"
  >,
  options: { requireCsrf?: boolean } = {}
): Promise<AdminRequestAuthResult> {
  const requireCsrf = options.requireCsrf ?? true;
  const rawToken = extractSessionTokenFromCookieHeader(headers.get("cookie"));
  const sessionResult = await verifyAdminSessionToken(rawToken, deps);

  if (!sessionResult.valid) {
    return {
      authorized: false,
      status: 401,
      body: {
        error: "Authentication required.",
        code: sessionResult.reason,
      },
    };
  }

  if (requireCsrf) {
    if (!verifySameOrigin(headers, deps.appUrl, deps.nodeEnv)) {
      return {
        authorized: false,
        status: 403,
        body: {
          error: "Cross-origin request rejected.",
          code: "csrf_origin_mismatch",
        },
      };
    }

    if (!verifyCsrfHeader(sessionResult.session.csrf_token, headers)) {
      return {
        authorized: false,
        status: 403,
        body: {
          error: "Invalid or missing CSRF token.",
          code: "csrf_invalid",
        },
      };
    }
  }

  return {
    authorized: true,
    session: sessionResult.session,
  };
}

export interface LogoutOutcome {
  status: number;
  body: Record<string, unknown>;
  clearCookie: boolean;
  cookieOptions: CookieOptions;
}

/**
 * Revokes the current server-side session and instructs the browser to clear
 * the cookie. Enforces Origin and CSRF checks when an active session exists
 * so attackers cannot trigger cross-site logout CSRF.
 */
export async function processAdminLogout(
  headers: Headers,
  deps: Pick<
    AdminAuthDeps,
    | "findSessionByTokenHash"
    | "touchSessionLastSeen"
    | "revokeSessionByTokenHash"
    | "appUrl"
    | "nodeEnv"
    | "nowMs"
  >
): Promise<LogoutOutcome> {
  const clearOptions = getClearSessionCookieOptions(deps.nodeEnv);

  if (!verifySameOrigin(headers, deps.appUrl, deps.nodeEnv)) {
    return {
      status: 403,
      body: {
        error: "Cross-origin request rejected.",
        code: "csrf_origin_mismatch",
      },
      clearCookie: false,
      cookieOptions: clearOptions,
    };
  }

  const rawToken = extractSessionTokenFromCookieHeader(headers.get("cookie"));
  if (!rawToken) {
    return {
      status: 200,
      body: { ok: true },
      clearCookie: true,
      cookieOptions: clearOptions,
    };
  }

  const sessionResult = await verifyAdminSessionToken(rawToken, deps);
  if (sessionResult.valid) {
    if (!verifyCsrfHeader(sessionResult.session.csrf_token, headers)) {
      return {
        status: 403,
        body: {
          error: "Invalid or missing CSRF token.",
          code: "csrf_invalid",
        },
        clearCookie: false,
        cookieOptions: clearOptions,
      };
    }

    await deps.revokeSessionByTokenHash(sha256Hex(rawToken));
  }

  return {
    status: 200,
    body: { ok: true },
    clearCookie: true,
    cookieOptions: clearOptions,
  };
}
