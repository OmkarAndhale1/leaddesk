import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { verifyCronRequest } from "@/lib/cron-auth";
import {
  generateDailySummary,
  isValidIsoCalendarDate,
} from "@/lib/daily-summary";
import { parseJsonWithSizeLimit } from "@/lib/lead-intake";
import type { WebhookEvent } from "@/lib/types";
import {
  buildSafeWebhookPayload,
  classifyWebhookHttpStatus,
  isPrivateOrReservedIp,
  parseRetryAfterSeconds,
  pinnedHttpPost,
  readResponseBodyLimited,
  redactWebhookUrlForStorage,
  resolveAndPinWebhookAddress,
  runWebhookWorkerBatch,
  signWebhookPayload,
  stripIpv6Brackets,
  validateWebhookDestinationUrl,
  WEBHOOK_DEFAULT_BATCH_SIZE,
  WEBHOOK_MAX_CONCURRENCY,
  WEBHOOK_MAX_RESPONSE_BYTES,
  WEBHOOK_MAX_RESPONSE_CHARS,
  type RecordWebhookAttemptInput,
} from "@/lib/webhook-worker";

const TEST_WEBHOOK_URL = "https://hooks.example.com/leaddesk";
const TEST_WEBHOOK_SECRET = "test-webhook-signing-secret-32bytes";
const TEST_CRON_SECRET = "test-cron-secret-value-at-least-32-bytes";

function makeEvent(overrides: Partial<WebhookEvent> = {}): WebhookEvent {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    lead_id: "11111111-1111-4111-8111-111111111111",
    event_type: "lead.qualified",
    idempotency_key: "lead:11111111-1111-4111-8111-111111111111:qualified:1",
    payload: {
      event: "lead.qualified",
      occurred_at: "2026-12-19T12:00:00.000Z",
      qualification_number: 1,
      previous_status: "contacted",
      source_ip_hash: "should-never-be-sent",
      session_token: "should-never-be-sent",
      lead: {
        id: "11111111-1111-4111-8111-111111111111",
        full_name: "Meera Joshi",
        email: "meera@example.in",
        phone: "9876543210",
        company_name: "Joshi Systems",
        budget_tier: "5l_to_10l",
        status: "qualified",
        submission_count: 2,
        first_submitted_at: "2026-12-18T10:00:00.000Z",
        last_submitted_at: "2026-12-19T11:30:00.000Z",
        source_ip_hash: "must-strip",
      },
    },
    status: "processing",
    attempt_count: 1,
    max_attempts: 5,
    next_attempt_at: "2026-12-19T12:00:00.000Z",
    locked_at: "2026-12-19T12:00:01.000Z",
    delivered_at: null,
    last_error: null,
    created_at: "2026-12-19T12:00:00.000Z",
    updated_at: "2026-12-19T12:00:01.000Z",
    ...overrides,
  };
}

describe("Phase 5: SSRF, bracketed IPv6, CIDR & DNS pinning (A1, A2, A7)", () => {
  it("strips brackets and blocks private/loopback/link-local/multicast/reserved IPs (A1 + A7)", () => {
    expect(stripIpv6Brackets("[::1]")).toBe("::1");

    const blockedIps = [
      "0.0.0.0",
      "10.0.0.5",
      "100.100.100.200", // cloud metadata / CGNAT
      "127.0.0.1",
      "169.254.169.254", // AWS/GCP/Azure metadata
      "172.16.0.1",
      "192.0.0.1",
      "192.168.1.1",
      "198.18.0.1", // benchmarking
      "224.0.0.1", // multicast
      "240.0.0.1", // reserved
      "255.255.255.255",
      "::",
      "::1",
      "[::1]",
      "[fc00::1]",
      "[fd12:3456::1]",
      "[fe80::1]",
      "[febf::1]", // upper end of fe80::/10
      "[ff02::1]", // multicast
      "[::ffff:169.254.169.254]",
      "[::ffff:a9fe:a9fe]", // hex IPv4-mapped metadata IP
      "[::ffff:127.0.0.1]",
      "[64:ff9b::127.0.0.1]", // NAT64
      "[2001:db8::1]", // documentation
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `expected blocked: ${ip}`).toBe(true);
    }

    // Valid public IPv4 & IPv6
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("blocks bracketed IPv6, private, credential, and non-HTTPS URLs in production", () => {
    expect(validateWebhookDestinationUrl(TEST_WEBHOOK_URL, "production").ok).toBe(true);
    expect(validateWebhookDestinationUrl("http://hooks.example.com/a", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://user:pass@hooks.example.com/a", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://localhost:3000/hook", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://metadata.google.internal/x", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://[::1]/hook", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://[::ffff:169.254.169.254]/latest", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://[fc00::1]/hook", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("https://[fe80::1]/hook", "production").ok).toBe(false);
    expect(validateWebhookDestinationUrl("http://127.0.0.1:4000/hook", "development").ok).toBe(true);
    expect(validateWebhookDestinationUrl("", "production").ok).toBe(false);
  });

  it("validates ALL DNS A/AAAA records and rejects private/mixed/empty DNS results (A2)", async () => {
    const parsed = new URL("https://hooks.example.com/webhook");

    const ok = await resolveAndPinWebhookAddress(parsed, {
      nodeEnv: "production",
      dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(ok).toEqual({
      ok: true,
      pinned: { address: "93.184.216.34", family: 4 },
    });

    // Dual-record attack: first public, second metadata IP -> MUST reject
    const mixed = await resolveAndPinWebhookAddress(parsed, {
      nodeEnv: "production",
      dnsLookupImpl: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
    });
    expect(mixed.ok).toBe(false);

    const ipv6Private = await resolveAndPinWebhookAddress(parsed, {
      nodeEnv: "production",
      dnsLookupImpl: async () => [{ address: "::ffff:10.0.0.1", family: 6 }],
    });
    expect(ipv6Private.ok).toBe(false);

    const empty = await resolveAndPinWebhookAddress(parsed, {
      nodeEnv: "production",
      dnsLookupImpl: async () => [],
    });
    expect(empty.ok).toBe(false);
  });

  it("blocks worker batch before claiming events when DNS resolves privately (A2)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const claimMock = vi.fn(async () => [makeEvent()]);

    const res = await runWebhookWorkerBatch({
      webhookUrl: TEST_WEBHOOK_URL,
      nodeEnv: "production",
      dnsLookupImpl: async () => [{ address: "127.0.0.1", family: 4 }],
      claimDueEvents: claimMock,
      recordAttempt: async () => ({ found: true, applied: true, status: "failed" }),
    });

    expect(res.configured).toBe(false);
    expect(res.claimed).toBe(0);
    expect(claimMock).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("pins socket connection IP while preserving Host header and capping response at 4 KB (A2, A3)", async () => {
    let seenHost = "";
    const server = http.createServer((req, res) => {
      seenHost = req.headers.host ?? "";
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("A".repeat(100 * 1024)); // 100 KB oversized response
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      // Uses unresolvable hostname `pinned.invalid` — only succeeds because socket pins to 127.0.0.1
      const result = await pinnedHttpPost({
        parsedUrl: new URL(`http://pinned.invalid:${port}/webhook?secret=abc`),
        pinned: { address: "127.0.0.1", family: 4 },
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true }),
        timeoutMs: 5000,
        maxResponseBytes: WEBHOOK_MAX_RESPONSE_BYTES,
      });

      expect(result.status).toBe(200);
      expect(seenHost).toBe(`pinned.invalid:${port}`);
      expect(result.bodyText?.length).toBe(WEBHOOK_MAX_RESPONSE_CHARS);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("Phase 5: response cap, URL redaction, payload & status classification (A3, A5)", () => {
  it("cancels oversized Web Fetch response streams at 4 KB (A3)", async () => {
    let cancelled = false;
    let chunksPulled = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(2048).fill(66)); // 'B'
      },
      cancel() {
        cancelled = true;
      },
    });

    const response = new Response(stream, { status: 200 });
    const body = await readResponseBodyLimited(response, WEBHOOK_MAX_RESPONSE_BYTES);
    expect(cancelled).toBe(true);
    expect(chunksPulled).toBeLessThanOrEqual(3);
    expect(body?.length).toBe(WEBHOOK_MAX_RESPONSE_CHARS);
  });

  it("redacts query strings and fragments before storing request_url (A5)", () => {
    expect(
      redactWebhookUrlForStorage(
        "https://hooks.example.com/leaddesk?api_key=supersecret#frag"
      )
    ).toBe("https://hooks.example.com/leaddesk");
    expect(redactWebhookUrlForStorage("not-a-url")).toBe("[invalid-url]");
  });

  it("allow-lists outbound fields and strips sensitive internal values", () => {
    const payload = buildSafeWebhookPayload(makeEvent());
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("should-never-be-sent");
    expect(serialized).not.toContain("must-strip");
    expect(serialized).not.toContain("source_ip_hash");
    expect(serialized).not.toContain("session_token");
  });

  it("classifies HTTP status codes accurately and clamps Retry-After", () => {
    expect(classifyWebhookHttpStatus(200)).toEqual({ succeeded: true, forceDeadLetter: false });
    expect(classifyWebhookHttpStatus(408)).toEqual({ succeeded: false, forceDeadLetter: false });
    expect(classifyWebhookHttpStatus(429)).toEqual({ succeeded: false, forceDeadLetter: false });
    expect(classifyWebhookHttpStatus(500)).toEqual({ succeeded: false, forceDeadLetter: false });
    expect(classifyWebhookHttpStatus(400)).toEqual({ succeeded: false, forceDeadLetter: true });
    expect(classifyWebhookHttpStatus(404)).toEqual({ succeeded: false, forceDeadLetter: true });
    expect(parseRetryAfterSeconds("120")).toBe(120);
    expect(parseRetryAfterSeconds("1")).toBe(5);
    expect(parseRetryAfterSeconds("99999")).toBe(3600);
    expect(parseRetryAfterSeconds("invalid")).toBeNull();
  });
});

describe("Phase 5: webhook worker delivery, concurrency, deadline & fencing (A4, A5)", () => {
  it("delivers with Idempotency-Key, HMAC signature, and redacted request_url (A5)", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const event = makeEvent();
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    const recorded: RecordWebhookAttemptInput[] = [];

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    });

    const result = await runWebhookWorkerBatch({
      webhookUrl: `${TEST_WEBHOOK_URL}?token=must-be-redacted#section`,
      webhookSecret: TEST_WEBHOOK_SECRET,
      nodeEnv: "production",
      nowMs: () => 1_766_145_600_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
      claimDueEvents: async () => [event],
      recordAttempt: async (input) => {
        recorded.push(input);
        return { found: true, applied: true, status: "delivered" };
      },
    });

    expect(result.delivered).toBe(1);
    expect(capturedHeaders["Idempotency-Key"]).toBe(event.idempotency_key);
    const ts = capturedHeaders["X-LeadDesk-Timestamp"];
    const expectedSig = `sha256=${createHmac("sha256", TEST_WEBHOOK_SECRET)
      .update(`${ts}.${capturedBody}`, "utf8")
      .digest("hex")}`;
    expect(capturedHeaders["X-LeadDesk-Signature"]).toBe(expectedSig);
    expect(signWebhookPayload(capturedBody, ts, TEST_WEBHOOK_SECRET)).toBe(expectedSig);
    expect(recorded[0].requestUrl).toBe(TEST_WEBHOOK_URL);
    expect(recorded[0].requestUrl).not.toContain("must-be-redacted");
    infoSpy.mockRestore();
  });

  it("uses default batch size 5 and enforces bounded concurrency of 3 (A4)", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(WEBHOOK_DEFAULT_BATCH_SIZE).toBe(5);
    expect(WEBHOOK_MAX_CONCURRENCY).toBe(3);

    let inFlight = 0;
    let peakInFlight = 0;
    let seenBatchSize = 0;

    const events = Array.from({ length: 6 }, (_, i) =>
      makeEvent({ id: `ev-${i + 1}`, attempt_count: 1 })
    );

    const result = await runWebhookWorkerBatch({
      webhookUrl: TEST_WEBHOOK_URL,
      nodeEnv: "production",
      fetchImpl: (async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
      claimDueEvents: async ({ batchSize }) => {
        seenBatchSize = batchSize;
        return events;
      },
      recordAttempt: async () => ({
        found: true,
        applied: true,
        status: "delivered",
      }),
    });

    expect(seenBatchSize).toBe(5);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
    expect(result.delivered).toBe(6);
    infoSpy.mockRestore();
  });

  it("defers unstarted events cleanly when batch deadline is reached (A4)", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    let tick = 1000;
    const recorded: RecordWebhookAttemptInput[] = [];

    const result = await runWebhookWorkerBatch({
      webhookUrl: TEST_WEBHOOK_URL,
      nodeEnv: "production",
      concurrency: 1,
      batchDeadlineMs: 100,
      nowMs: () => tick,
      fetchImpl: (async () => {
        tick += 200; // exceed deadline after event 1
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
      claimDueEvents: async () => [
        makeEvent({ id: "ev-1" }),
        makeEvent({ id: "ev-2" }),
      ],
      recordAttempt: async (input) => {
        recorded.push(input);
        return {
          found: true,
          applied: true,
          status: input.succeeded ? "delivered" : "failed",
        };
      },
    });

    expect(result.delivered).toBe(1);
    expect(result.deferred).toBe(1);
    expect(recorded[1].retryDelaySeconds).toBe(5);
    expect(recorded[1].forceDeadLetter).toBe(false);
    infoSpy.mockRestore();
  });

  it("schedules retries for 5xx/429, dead-letters 4xx, and counts fenced attempts", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const recorded: RecordWebhookAttemptInput[] = [];

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("boom", { status: 503 }))
      .mockResolvedValueOnce(
        new Response("slow", { status: 429, headers: { "Retry-After": "90" } })
      )
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }))
      .mockRejectedValueOnce(new Error("socket hang up"));

    const result = await runWebhookWorkerBatch({
      webhookUrl: TEST_WEBHOOK_URL,
      nodeEnv: "production",
      concurrency: 1,
      fetchImpl: fetchMock as unknown as typeof fetch,
      claimDueEvents: async () => [
        makeEvent({ id: "ev-503" }),
        makeEvent({ id: "ev-429" }),
        makeEvent({ id: "ev-404" }),
        makeEvent({ id: "ev-fenced" }),
        makeEvent({ id: "ev-net" }),
      ],
      recordAttempt: async (input) => {
        recorded.push(input);
        if (input.eventId === "ev-fenced") {
          return { found: true, applied: false, reason: "terminal_state", status: "delivered" };
        }
        return {
          found: true,
          applied: true,
          status: input.forceDeadLetter ? "dead_letter" : "failed",
        };
      },
    });

    expect(result.retried).toBe(3);
    expect(result.dead_lettered).toBe(1);
    expect(result.fenced_out).toBe(1);
    expect(recorded[1].retryDelaySeconds).toBe(90);
    expect(recorded[2].forceDeadLetter).toBe(true);
    expect(recorded[4].errorMessage).toContain("Network error");
    infoSpy.mockRestore();
    errSpy.mockRestore();
  });
});

describe("Phase 5: cron auth, empty JSON body & daily summary (A6)", () => {
  it("enforces min 16-char CRON_SECRET in production and checks headers constantly", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const missing = verifyCronRequest(new Headers(), "", "production");
    expect(missing.authorized).toBe(false);
    if (!missing.authorized) expect(missing.status).toBe(500);

    const tooShort = verifyCronRequest(
      new Headers({ "x-cron-secret": "short-secret" }),
      "short-secret",
      "production"
    );
    expect(tooShort.authorized).toBe(false);
    if (!tooShort.authorized) expect(tooShort.status).toBe(500);

    expect(
      verifyCronRequest(new Headers({ "x-cron-secret": "wrong" }), TEST_CRON_SECRET, "production")
        .authorized
    ).toBe(false);
    expect(
      verifyCronRequest(new Headers({ "x-cron-secret": TEST_CRON_SECRET }), TEST_CRON_SECRET, "production")
        .authorized
    ).toBe(true);
    expect(
      verifyCronRequest(
        new Headers({ authorization: `Bearer ${TEST_CRON_SECRET}` }),
        TEST_CRON_SECRET,
        "production"
      ).authorized
    ).toBe(true);

    errSpy.mockRestore();
  });

  it("accepts empty JSON body when allowEmpty is enabled and keeps strict default", async () => {
    const emptyCronReq = new Request("http://localhost/api/cron/daily", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "",
    });
    const ok = await parseJsonWithSizeLimit(emptyCronReq, 1024, {
      allowEmpty: true,
    });
    expect(ok).toEqual({ ok: true, data: {} });

    const strictReq = new Request("http://localhost/api/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "",
    });
    const rejected = await parseJsonWithSizeLimit(strictReq, 1024);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.status).toBe(400);
  });

  it("validates dates, returns structured Asia/Kolkata summary, and masks DB errors", async () => {
    expect(isValidIsoCalendarDate("2026-12-18")).toBe(true);
    expect(isValidIsoCalendarDate("2026-02-31")).toBe(false);
    expect(
      (await generateDailySummary({ date: "2026-02-31" }, async () => null)).status
    ).toBe(400);

    const validSummary = {
      date: "2026-12-18",
      timezone: "Asia/Kolkata" as const,
      window_start: "2026-12-17T18:30:00.000Z",
      window_end: "2026-12-18T18:30:00.000Z",
      total_leads_created: 4,
      leads_by_status: { new: 2, contacted: 1, qualified: 1, lost: 0 },
      leads_by_budget: {
        under_50k: 1,
        "50k_to_2l": 1,
        "2l_to_5l": 1,
        "5l_to_10l": 1,
        above_10l: 0,
      },
      status_transitions: {
        total: 2,
        by_to_status: { new: 0, contacted: 1, qualified: 1, lost: 0 },
        by_pair: { "new->contacted": 1, "contacted->qualified": 1 },
      },
    };

    const ok = await generateDailySummary({}, async () => validSummary);
    expect(ok.status).toBe(200);
    expect(ok.body.summary).toEqual(validSummary);

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const dbFail = await generateDailySummary({}, async () => {
      throw new Error("secret postgres error details");
    });
    expect(dbFail.status).toBe(500);
    expect(JSON.stringify(dbFail.body)).not.toContain("postgres");
    errSpy.mockRestore();
  });

  it("supports GET and POST on /api/cron/daily with identical secret protection", async () => {
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    const validSummary = {
      date: "2026-12-18",
      timezone: "Asia/Kolkata" as const,
      window_start: "2026-12-17T18:30:00.000Z",
      window_end: "2026-12-18T18:30:00.000Z",
      total_leads_created: 1,
      leads_by_status: { new: 1, contacted: 0, qualified: 0, lost: 0 },
      leads_by_budget: {
        under_50k: 0,
        "50k_to_2l": 1,
        "2l_to_5l": 0,
        "5l_to_10l": 0,
        above_10l: 0,
      },
      status_transitions: {
        total: 0,
        by_to_status: { new: 0, contacted: 0, qualified: 0, lost: 0 },
        by_pair: {},
      },
    };
    const supabaseAdmin = await import("@/lib/supabase-admin");
    const rpcSpy = vi.fn(async () => ({ data: validSummary, error: null }));
    const clientSpy = vi
      .spyOn(supabaseAdmin, "getSupabaseAdminClient")
      .mockReturnValue({ rpc: rpcSpy } as unknown as ReturnType<
        typeof supabaseAdmin.getSupabaseAdminClient
      >);

    try {
      const route = await import("@/app/api/cron/daily/route");

      // Missing header on GET -> 401
      const unauthGet = await route.GET(
        new Request("http://localhost/api/cron/daily")
      );
      expect(unauthGet.status).toBe(401);
      expect(unauthGet.headers.get("Cache-Control")).toBe("no-store");

      // Query-string secret must NOT be accepted on GET -> 401
      const querySecretGet = await route.GET(
        new Request(
          `http://localhost/api/cron/daily?secret=${encodeURIComponent(TEST_CRON_SECRET)}`
        )
      );
      expect(querySecretGet.status).toBe(401);

      // Missing header on POST -> 401
      const unauthPost = await route.POST(
        new Request("http://localhost/api/cron/daily", { method: "POST" })
      );
      expect(unauthPost.status).toBe(401);
      expect(unauthPost.headers.get("Cache-Control")).toBe("no-store");

      // Authorized GET with invalid date -> 400
      const badDateGet = await route.GET(
        new Request("http://localhost/api/cron/daily?date=2026-02-31", {
          headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
        })
      );
      expect(badDateGet.status).toBe(400);
      expect(badDateGet.headers.get("Cache-Control")).toBe("no-store");

      // Authorized GET with valid date -> 200 and passes date to RPC
      const okGet = await route.GET(
        new Request("http://localhost/api/cron/daily?date=2026-12-18", {
          headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
        })
      );
      expect(okGet.status).toBe(200);
      expect(okGet.headers.get("Cache-Control")).toBe("no-store");
      expect(rpcSpy).toHaveBeenLastCalledWith("get_daily_summary", {
        p_target_date: "2026-12-18",
      });

      // Authorized POST with empty JSON body -> 200 (defaults to null / yesterday IST)
      const okPost = await route.POST(
        new Request("http://localhost/api/cron/daily", {
          method: "POST",
          headers: {
            "x-cron-secret": TEST_CRON_SECRET,
            "content-type": "application/json",
          },
          body: "",
        })
      );
      expect(okPost.status).toBe(200);
      expect(okPost.headers.get("Cache-Control")).toBe("no-store");
      expect(rpcSpy).toHaveBeenLastCalledWith("get_daily_summary", {
        p_target_date: null,
      });
    } finally {
      clientSpy.mockRestore();
      if (prevSecret === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prevSecret;
      }
    }
  });
});
