import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  ADMIN_SESSION_COOKIE_NAME,
  authenticateAdminLogin,
  authorizeAdminRequest,
  CSRF_HEADER_NAME,
  extractSessionTokenFromCookieHeader,
  getClearSessionCookieOptions,
  getSessionCookieOptions,
  getSessionTtlHours,
  isValidSessionTokenFormat,
  processAdminLogout,
  SESSION_LAST_SEEN_THROTTLE_MS,
  verifyAdminSessionToken,
  verifySameOrigin,
  type AdminAuthDeps,
  type AdminSessionRecord,
} from "@/lib/auth";
import { hashPassword, sha256Hex } from "@/lib/password";
import { validateSupabaseAdminUrl } from "@/lib/supabase-admin";

const TEST_PASSWORD = "Admin!Strong#Password2026";
const TEST_IP_SECRET = "phase3-test-ip-hmac-secret-32bytes";
const TEST_APP_URL = "https://leaddesk.example";
let TEST_PASSWORD_HASH = "";

beforeAll(async () => {
  TEST_PASSWORD_HASH = await hashPassword(TEST_PASSWORD);
});

function createInMemoryDeps(overrides: Partial<AdminAuthDeps> = {}) {
  const store = new Map<string, AdminSessionRecord>();
  const nowRef = { value: Date.parse("2026-12-19T14:00:00.000Z") };

  const deps: AdminAuthDeps = {
    adminPasswordHash: TEST_PASSWORD_HASH,
    ipHashSecret: TEST_IP_SECRET,
    sessionTtlHours: 24,
    appUrl: TEST_APP_URL,
    nodeEnv: "production",
    nowMs: () => nowRef.value,
    checkRateLimit: vi.fn(async () => ({
      allowed: true,
      current_count: 1,
      remaining: 4,
      retry_after_seconds: 0,
    })),
    createSession: vi.fn(
      async ({ tokenHash, csrfToken, ipHash, userAgent, expiresAt }) => {
        const record: AdminSessionRecord = {
          id: "sess-1",
          token_hash: tokenHash,
          csrf_token: csrfToken,
          ip_hash: ipHash,
          user_agent: userAgent,
          created_at: new Date(nowRef.value).toISOString(),
          last_seen_at: new Date(nowRef.value).toISOString(),
          expires_at: expiresAt,
          revoked_at: null,
        };
        store.set(tokenHash, record);
        return { id: record.id, expires_at: record.expires_at };
      }
    ),
    findSessionByTokenHash: vi.fn(async (tokenHash) => {
      return store.get(tokenHash) ?? null;
    }),
    touchSessionLastSeen: vi.fn(async () => undefined),
    revokeSessionByTokenHash: vi.fn(async (tokenHash) => {
      const existing = store.get(tokenHash);
      if (existing && existing.revoked_at === null) {
        store.set(tokenHash, {
          ...existing,
          revoked_at: new Date(nowRef.value).toISOString(),
        });
      }
    }),
    ...overrides,
  };

  return { deps, store, nowRef };
}

function makeOriginHeaders(extra: Record<string, string> = {}) {
  return new Headers({
    origin: TEST_APP_URL,
    host: "leaddesk.example",
    "x-vercel-forwarded-for": "203.0.113.10",
    "user-agent": "LeadDeskTest/1.0",
    ...extra,
  });
}

describe("Phase 3: admin authentication, sessions, and CSRF", () => {
  it("authenticates correct password, stores only SHA-256 hash, and never exposes raw token in body", async () => {
    const { deps, store } = createInMemoryDeps();
    const res = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );

    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(true);
    expect(typeof res.body.csrf_token).toBe("string");
    expect(res.sessionCookie?.value.length).toBeGreaterThanOrEqual(43);

    const rawToken = res.sessionCookie!.value;
    expect(JSON.stringify(res.body)).not.toContain(rawToken);
    expect(JSON.stringify(res.body)).not.toContain(TEST_PASSWORD_HASH);

    const expectedHash = sha256Hex(rawToken);
    expect(store.has(expectedHash)).toBe(true);
    expect(store.has(rawToken)).toBe(false);
  });

  it("sets strict cookie attributes (HttpOnly, SameSite=Strict, Path=/, Secure in prod)", () => {
    const prod = getSessionCookieOptions(86400, "production");
    expect(prod).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: 86400,
    });

    const dev = getSessionCookieOptions(3600, "development");
    expect(dev.secure).toBe(false);
    expect(dev.httpOnly).toBe(true);
    expect(dev.sameSite).toBe("strict");

    const cleared = getClearSessionCookieOptions("production");
    expect(cleared.maxAge).toBe(0);
    expect(cleared.secure).toBe(true);
    expect(cleared.sameSite).toBe("strict");

    expect(getSessionTtlHours("48")).toBe(48);
    expect(getSessionTtlHours("999")).toBe(168);
    expect(getSessionTtlHours("0")).toBe(1);
    expect(getSessionTtlHours("invalid")).toBe(24);
  });

  it("rejects incorrect password with generic 401 and creates no session", async () => {
    const { deps, store } = createInMemoryDeps();
    const res = await authenticateAdminLogin(
      { password: "wrong-password" },
      makeOriginHeaders(),
      deps
    );
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Invalid credentials.");
    expect(res.sessionCookie).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("rejects missing password with 400 and creates no session", async () => {
    const { deps, store } = createInMemoryDeps();
    const res = await authenticateAdminLogin({}, makeOriginHeaders(), deps);
    expect(res.status).toBe(400);
    expect(store.size).toBe(0);
  });

  it("fails safely with 500 when ADMIN_PASSWORD_HASH is missing or env-corrupted", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps, store } = createInMemoryDeps({ adminPasswordHash: "" });
    const res = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("ADMIN_PASSWORD_HASH");
    expect(store.size).toBe(0);

    const corrupted = createInMemoryDeps({ adminPasswordHash: "scrypt6384" });
    const res2 = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      corrupted.deps
    );
    expect(res2.status).toBe(500);
    expect(JSON.stringify(res2.body)).not.toContain("scrypt6384");
    expect(corrupted.store.size).toBe(0);
    errSpy.mockRestore();
  });

  it("verifies active sessions and rejects expired or revoked sessions", async () => {
    const { deps, nowRef } = createInMemoryDeps({ sessionTtlHours: 1 });
    const login = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    const token = login.sessionCookie!.value;

    const valid = await verifyAdminSessionToken(token, deps);
    expect(valid.valid).toBe(true);

    // Advance past 1-hour expiry
    nowRef.value += 3600 * 1000 + 1000;
    const expired = await verifyAdminSessionToken(token, deps);
    expect(expired).toEqual({ valid: false, reason: "expired_session" });

    // Revoke and check
    nowRef.value -= 2000;
    await deps.revokeSessionByTokenHash(sha256Hex(token));
    const revoked = await verifyAdminSessionToken(token, deps);
    expect(revoked).toEqual({ valid: false, reason: "revoked_session" });
  });

  it("revokes session on logout, clears cookie, and blocks reuse", async () => {
    const { deps } = createInMemoryDeps();
    const login = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    const token = login.sessionCookie!.value;
    const csrf = String(login.body.csrf_token);

    const logoutHeaders = makeOriginHeaders({
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      [CSRF_HEADER_NAME]: csrf,
    });
    const logout = await processAdminLogout(logoutHeaders, deps);
    expect(logout.status).toBe(200);
    expect(logout.clearCookie).toBe(true);
    expect(logout.cookieOptions.maxAge).toBe(0);

    const reuse = await authorizeAdminRequest(
      makeOriginHeaders({
        cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}`,
      }),
      deps,
      { requireCsrf: false }
    );
    expect(reuse.authorized).toBe(false);
    if (!reuse.authorized) {
      expect(reuse.status).toBe(401);
      expect(reuse.body.code).toBe("revoked_session");
    }
  });

  it("rejects CSRF attacks (missing token, wrong token, cross-origin, missing Origin)", async () => {
    const { deps } = createInMemoryDeps();
    const login = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    const token = login.sessionCookie!.value;
    const csrf = String(login.body.csrf_token);

    expect(
      verifySameOrigin(new Headers({ origin: "https://evil.example", host: "leaddesk.example" }), TEST_APP_URL, "production")
    ).toBe(false);
    expect(verifySameOrigin(new Headers({ host: "leaddesk.example" }), TEST_APP_URL, "production")).toBe(false);

    const missingCsrf = await authorizeAdminRequest(
      makeOriginHeaders({ cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}` }),
      deps,
      { requireCsrf: true }
    );
    expect(missingCsrf.authorized).toBe(false);
    if (!missingCsrf.authorized) expect(missingCsrf.status).toBe(403);

    const badCsrf = await authorizeAdminRequest(
      makeOriginHeaders({
        cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}`,
        [CSRF_HEADER_NAME]: "wrong-csrf-token",
      }),
      deps,
      { requireCsrf: true }
    );
    expect(badCsrf.authorized).toBe(false);
    if (!badCsrf.authorized) expect(badCsrf.status).toBe(403);

    const crossOrigin = await authorizeAdminRequest(
      makeOriginHeaders({
        origin: "https://attacker.example",
        cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}`,
        [CSRF_HEADER_NAME]: csrf,
      }),
      deps,
      { requireCsrf: true }
    );
    expect(crossOrigin.authorized).toBe(false);
    if (!crossOrigin.authorized) expect(crossOrigin.status).toBe(403);

    const ok = await authorizeAdminRequest(
      makeOriginHeaders({
        cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}`,
        [CSRF_HEADER_NAME]: csrf,
      }),
      deps,
      { requireCsrf: true }
    );
    expect(ok.authorized).toBe(true);
  });

  it("enforces login rate limiting (429 + Retry-After)", async () => {
    const { deps, store } = createInMemoryDeps({
      checkRateLimit: vi.fn(async () => ({
        allowed: false,
        current_count: 5,
        remaining: 0,
        retry_after_seconds: 600,
      })),
    });

    const res = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    expect(res.status).toBe(429);
    expect(res.headers?.["Retry-After"]).toBe("600");
    expect(store.size).toBe(0);
  });

  it("extracts valid opaque cookie tokens and rejects malformed values", () => {
    const good = "AbCdEf0123456789_-AbCdEf0123456789_-";
    expect(
      extractSessionTokenFromCookieHeader(
        `other=1; ${ADMIN_SESSION_COOKIE_NAME}=${good}`
      )
    ).toBe(good);
    expect(
      extractSessionTokenFromCookieHeader(`${ADMIN_SESSION_COOKIE_NAME}=short`)
    ).toBeNull();
    expect(
      extractSessionTokenFromCookieHeader(
        `${ADMIN_SESSION_COOKIE_NAME}=bad!chars!here!1234567890`
      )
    ).toBeNull();
    expect(isValidSessionTokenFormat(good)).toBe(true);
    expect(isValidSessionTokenFormat("short")).toBe(false);
    expect(isValidSessionTokenFormat("bad!chars!here!1234567890")).toBe(false);
    expect(isValidSessionTokenFormat(null)).toBe(false);
  });

  it("rejects localhost/127.0.0.1 prefix spoofing in verifySameOrigin (S2)", () => {
    // Prefix-spoofed hostnames MUST be rejected over http in production
    expect(
      verifySameOrigin(
        new Headers({
          origin: "http://localhost.attacker.com",
          host: "localhost.attacker.com",
          "x-forwarded-proto": "http",
        }),
        undefined,
        "production"
      )
    ).toBe(false);
    expect(
      verifySameOrigin(
        new Headers({
          origin: "http://127.0.0.1.attacker.com",
          host: "127.0.0.1.attacker.com",
          "x-forwarded-proto": "http",
        }),
        undefined,
        "production"
      )
    ).toBe(false);
    // Exact local hosts remain permitted for local production-mode testing
    expect(
      verifySameOrigin(
        new Headers({
          origin: "http://localhost:3000",
          host: "localhost:3000",
          "x-forwarded-proto": "http",
        }),
        undefined,
        "production"
      )
    ).toBe(true);
    expect(
      verifySameOrigin(
        new Headers({
          origin: "http://127.0.0.1:3000",
          host: "127.0.0.1:3000",
          "x-forwarded-proto": "http",
        }),
        undefined,
        "production"
      )
    ).toBe(true);
  });

  it("enforces HTTPS for SUPABASE_URL in production except exact local hosts (S4)", () => {
    expect(
      validateSupabaseAdminUrl("https://example.supabase.co", "production").protocol
    ).toBe("https:");
    expect(
      validateSupabaseAdminUrl("http://localhost:54321", "production").hostname
    ).toBe("localhost");
    expect(
      validateSupabaseAdminUrl("http://127.0.0.1:54321", "production").hostname
    ).toBe("127.0.0.1");
    expect(() =>
      validateSupabaseAdminUrl("http://example.supabase.co", "production")
    ).toThrow();
    expect(() =>
      validateSupabaseAdminUrl("http://localhost.attacker.com", "production")
    ).toThrow();
    expect(() =>
      validateSupabaseAdminUrl("ftp://example.supabase.co", "development")
    ).toThrow();
  });

  it("throttles touchSessionLastSeen updates to at most once per 5 minutes (S5)", async () => {
    const touchSpy = vi.fn(async () => undefined);
    const { deps, nowRef } = createInMemoryDeps({
      touchSessionLastSeen: touchSpy,
    });
    const login = await authenticateAdminLogin(
      { password: TEST_PASSWORD },
      makeOriginHeaders(),
      deps
    );
    const token = login.sessionCookie!.value;

    // Fresh session (<5 min): should NOT trigger DB write
    await verifyAdminSessionToken(token, deps);
    expect(touchSpy).toHaveBeenCalledTimes(0);

    // Advance 4 minutes: still throttled
    nowRef.value += 4 * 60 * 1000;
    await verifyAdminSessionToken(token, deps);
    expect(touchSpy).toHaveBeenCalledTimes(0);

    // Advance past 5-minute threshold: triggers single DB write
    nowRef.value += SESSION_LAST_SEEN_THROTTLE_MS;
    await verifyAdminSessionToken(token, deps);
    expect(touchSpy).toHaveBeenCalledTimes(1);
  });
});
