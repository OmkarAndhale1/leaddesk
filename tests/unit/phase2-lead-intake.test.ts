import { describe, expect, it, vi } from "vitest";
import {
  extractTrustedClientIp,
  FALLBACK_IP_BUCKET_KEY,
  hashClientIp,
  normalizeClientIp,
  resolveClientIpIdentity,
} from "@/lib/client-ip";
import {
  MAX_LEAD_BODY_BYTES,
  parseJsonWithSizeLimit,
  processLeadSubmission,
  type LeadIntakeDeps,
} from "@/lib/lead-intake";

const TEST_IP_SECRET = "unit-test-ip-hmac-secret-key-32bytes";

function makeValidPayload(overrides: Record<string, unknown> = {}) {
  return {
    full_name: "Priya Nair",
    email: "Priya@Example.IN",
    phone: "+91 98765 43210",
    company_name: "Nair Logistics",
    budget_tier: "2l_to_5l",
    message: "We want to streamline our B2B enquiry pipeline.",
    website: "",
    ...overrides,
  };
}

function makeDeps(overrides: Partial<LeadIntakeDeps> = {}): LeadIntakeDeps {
  return {
    ipHashSecret: TEST_IP_SECRET,
    checkRateLimit: vi.fn(async () => ({
      allowed: true,
      current_count: 1,
      remaining: 4,
      retry_after_seconds: 0,
    })),
    submitLeadAtomic: vi.fn(async () => ({
      lead_id: "11111111-1111-4111-8111-111111111111",
      message_id: "22222222-2222-4222-8222-222222222222",
      is_duplicate: false,
      matched_on: null,
      conflict_lead_id: null,
      submission_count: 1,
      status: "new" as const,
      last_submitted_at: "2026-12-19T14:00:00.000Z",
    })),
    ...overrides,
  };
}

describe("client-ip helper (trusted proxy, IPv6 /64, HMAC-SHA256)", () => {
  it("extracts trusted Vercel headers and ignores spoofed x-forwarded-for", () => {
    const spoofed = new Headers({ "x-forwarded-for": "1.2.3.4" });
    expect(extractTrustedClientIp(spoofed)).toBeNull();

    const vercel = new Headers({
      "x-vercel-forwarded-for": "203.0.113.10, 10.0.0.1",
      "x-forwarded-for": "198.51.100.99",
    });
    expect(extractTrustedClientIp(vercel)).toBe("203.0.113.10");

    const realIp = new Headers({ "x-real-ip": "198.51.100.42" });
    expect(extractTrustedClientIp(realIp)).toBe("198.51.100.42");
  });

  it("validates IPs, unwraps IPv4-mapped IPv6, and normalizes IPv6 to /64", () => {
    expect(normalizeClientIp("not-an-ip")).toBeNull();
    expect(normalizeClientIp("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeClientIp("2001:db8:abcd:0012::1")).toBe(
      "2001:0db8:abcd:0012::/64"
    );
    expect(normalizeClientIp("2001:db8:abcd:12:ffff:9999::77")).toBe(
      "2001:0db8:abcd:0012::/64"
    );
  });

  it("hashes normalized IPs with HMAC-SHA256 and uses shared fallback when missing", () => {
    const h1 = hashClientIp("203.0.113.10", TEST_IP_SECRET);
    const h2 = hashClientIp("203.0.113.10", "different-secret");
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toBe(h2);

    const fallback = resolveClientIpIdentity(
      new Headers(),
      "lead_submit",
      TEST_IP_SECRET
    );
    expect(fallback.usedFallbackBucket).toBe(true);
    expect(fallback.ipHash).toBeNull();
    expect(fallback.rateLimitBucket).toBe(
      `lead_submit:${FALLBACK_IP_BUCKET_KEY}`
    );
  });
});

describe("parseJsonWithSizeLimit", () => {
  it("rejects non-JSON Content-Type and oversized bodies", async () => {
    const wrongType = new Request("http://localhost/api/leads", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
    });
    expect((await parseJsonWithSizeLimit(wrongType)).ok).toBe(false);

    const oversized = new Request("http://localhost/api/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "x".repeat(MAX_LEAD_BODY_BYTES + 200) }),
    });
    const res = await parseJsonWithSizeLimit(oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });

  it("rejects malformed JSON and non-object JSON", async () => {
    const badJson = new Request("http://localhost/api/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    });
    const r1 = await parseJsonWithSizeLimit(badJson);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.status).toBe(400);

    const arrayJson = new Request("http://localhost/api/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    const r2 = await parseJsonWithSizeLimit(arrayJson);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.status).toBe(400);
  });
});

describe("processLeadSubmission (Phase 2 intake rules)", () => {
  const headers = new Headers({ "x-vercel-forwarded-for": "203.0.113.10" });

  it("accepts a valid submission and returns 201", async () => {
    const deps = makeDeps();
    const res = await processLeadSubmission(makeValidPayload(), headers, deps);

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.is_duplicate).toBe(false);
    expect(res.body.flagged_for_review).toBe(false);
    expect(deps.submitLeadAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "9876543210",
        dedupWindowHours: 24,
      })
    );
  });

  it("rejects missing name, invalid email, invalid Indian phone, invalid budget, and oversized message", async () => {
    const cases: Array<{ override: Record<string, unknown>; field: string }> = [
      { override: { full_name: "" }, field: "full_name" },
      { override: { email: "invalid-email" }, field: "email" },
      { override: { phone: "5123456789" }, field: "phone" },
      { override: { budget_tier: "free_tier" }, field: "budget_tier" },
      { override: { message: "a".repeat(4001) }, field: "message" },
    ];

    for (const testCase of cases) {
      const deps = makeDeps();
      const res = await processLeadSubmission(
        makeValidPayload(testCase.override),
        headers,
        deps
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("validation_error");
      expect(
        (res.body.fieldErrors as Record<string, string>)[testCase.field]
      ).toBeTruthy();
      expect(deps.submitLeadAtomic).not.toHaveBeenCalled();
    }
  });

  it("rejects honeypot submission without inserting into database", async () => {
    const deps = makeDeps();
    const res = await processLeadSubmission(
      makeValidPayload({ website: "https://bot.example" }),
      headers,
      deps
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("spam_detected");
    expect(deps.submitLeadAtomic).not.toHaveBeenCalled();
  });

  it("handles duplicate email and duplicate phone responses with 200", async () => {
    for (const matchedOn of ["email", "phone"] as const) {
      const deps = makeDeps({
        submitLeadAtomic: vi.fn(async () => ({
          lead_id: "11111111-1111-4111-8111-111111111111",
          message_id: "33333333-3333-4333-8333-333333333333",
          is_duplicate: true,
          matched_on: matchedOn,
          conflict_lead_id: null,
          submission_count: 2,
          status: "new" as const,
          last_submitted_at: "2026-12-19T14:05:00.000Z",
        })),
      });

      const res = await processLeadSubmission(makeValidPayload(), headers, deps);
      expect(res.status).toBe(200);
      expect(res.body.is_duplicate).toBe(true);
      expect(res.body.matched_on).toBe(matchedOn);
      expect(res.body.flagged_for_review).toBe(false);
    }
  });

  it("enforces rate limit (429 + Retry-After) without calling submit_lead_atomic", async () => {
    const deps = makeDeps({
      checkRateLimit: vi.fn(async () => ({
        allowed: false,
        current_count: 5,
        remaining: 0,
        retry_after_seconds: 1200,
      })),
    });

    const res = await processLeadSubmission(makeValidPayload(), headers, deps);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("rate_limited");
    expect(res.headers?.["Retry-After"]).toBe("1200");
    expect(deps.submitLeadAtomic).not.toHaveBeenCalled();
  });

  it("flags cross-lead conflicts for review without leaking conflict_lead_id", async () => {
    const deps = makeDeps({
      submitLeadAtomic: vi.fn(async () => ({
        lead_id: "11111111-1111-4111-8111-111111111111",
        message_id: "44444444-4444-4444-8444-444444444444",
        is_duplicate: true,
        matched_on: "email" as const,
        conflict_lead_id: "99999999-9999-4999-8999-999999999999",
        submission_count: 2,
        status: "new" as const,
        last_submitted_at: "2026-12-19T14:10:00.000Z",
      })),
    });

    const res = await processLeadSubmission(makeValidPayload(), headers, deps);
    expect(res.status).toBe(200);
    expect(res.body.is_duplicate).toBe(true);
    expect(res.body.matched_on).toBe("email");
    expect(res.body.flagged_for_review).toBe(true);
    expect(res.body).not.toHaveProperty("conflict_lead_id");
    expect(String(res.body.message).toLowerCase()).toContain("manual review");
  });

  it("masks internal database errors behind a safe 500 response", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeDeps({
      submitLeadAtomic: vi.fn(async () => {
        throw new Error("relation public.leads secret constraint leaked");
      }),
    });

    const res = await processLeadSubmission(makeValidPayload(), headers, deps);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("internal_error");
    expect(JSON.stringify(res.body)).not.toContain("public.leads");
    errorSpy.mockRestore();
  });
});
