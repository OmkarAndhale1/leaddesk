import { resolveClientIpIdentity } from "@/lib/client-ip";
import type { RateLimitResult, SubmitLeadResult } from "@/lib/types";
import { leadSubmissionSchema } from "@/lib/validation";

export const MAX_LEAD_BODY_BYTES = 16 * 1024; // 16 KB hard ceiling
export const LEAD_RATE_LIMIT_MAX_HITS = 5;
export const LEAD_RATE_LIMIT_WINDOW_SECONDS = 3600; // 1 hour
export const LEAD_DEDUP_WINDOW_HOURS = 24;

export interface LeadIntakeDeps {
  checkRateLimit: (params: {
    bucketKey: string;
    maxHits: number;
    windowSeconds: number;
  }) => Promise<RateLimitResult>;
  submitLeadAtomic: (params: {
    fullName: string;
    email: string;
    phone: string;
    companyName: string;
    budgetTier: string;
    message: string;
    sourceIpHash: string | null;
    dedupWindowHours: number;
  }) => Promise<SubmitLeadResult>;
  ipHashSecret?: string;
}

export interface LeadIntakeResponse {
  status: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
}

/**
 * Reads and parses a JSON request body while strictly enforcing `maxBytes`
 * using both the Content-Length header and a streaming byte counter (protects
 * against missing or spoofed Content-Length headers).
 */
export async function parseJsonWithSizeLimit(
  request: Request,
  maxBytes = MAX_LEAD_BODY_BYTES,
  options: { allowEmpty?: boolean } = {}
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string }
> {
  const allowEmpty = options.allowEmpty ?? false;
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return {
      ok: false,
      status: 415,
      code: "unsupported_media_type",
      error: "Request Content-Type must be application/json.",
    };
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "payload_too_large",
        error: "Enquiry request body is too large.",
      };
    }
  }

  if (!request.body) {
    if (allowEmpty) {
      return { ok: true, data: {} };
    }
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      error: "Request body is required.",
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          status: 413,
          code: "payload_too_large",
          error: "Enquiry request body is too large.",
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      ok: false,
      status: 400,
      code: "invalid_body",
      error: "Unable to read request body.",
    };
  }

  if (totalBytes === 0) {
    if (allowEmpty) {
      return { ok: true, data: {} };
    }
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      error: "Request body is required.",
    };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(merged);
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      error: "Malformed JSON request body.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      error: "Request body must be a JSON object.",
    };
  }

  return { ok: true, data: parsed as Record<string, unknown> };
}

/**
 * Extracts flat per-field error messages from a failed Zod v4 safeParse result.
 */
function extractFieldErrors(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>
): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !fieldErrors[key]) {
      fieldErrors[key] = issue.message;
    }
  }
  return fieldErrors;
}

/**
 * Core server-side enquiry submission workflow. Separated from the Next.js
 * route wrapper so every security and business rule can be tested directly.
 */
export async function processLeadSubmission(
  rawBody: Record<string, unknown>,
  headers: Headers,
  deps: LeadIntakeDeps
): Promise<LeadIntakeResponse> {
  // 1. Resolve privacy-preserving client IP identity (never trusts arbitrary XFF).
  let ipIdentity;
  try {
    ipIdentity = resolveClientIpIdentity(
      headers,
      "lead_submit",
      deps.ipHashSecret
    );
  } catch {
    console.error("[lead-intake] IP hashing configuration error");
    return {
      status: 500,
      body: {
        error: "We could not process your enquiry right now. Please try again later.",
        code: "server_config_error",
      },
    };
  }

  // 2. Enforce sliding-window IP rate limit (5 submissions / IP / hour).
  let rateLimit: RateLimitResult;
  try {
    rateLimit = await deps.checkRateLimit({
      bucketKey: ipIdentity.rateLimitBucket,
      maxHits: LEAD_RATE_LIMIT_MAX_HITS,
      windowSeconds: LEAD_RATE_LIMIT_WINDOW_SECONDS,
    });
  } catch (err) {
    console.error(
      "[lead-intake] Rate limit RPC failed:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return {
      status: 500,
      body: {
        error: "We could not process your enquiry right now. Please try again later.",
        code: "internal_error",
      },
    };
  }

  if (!rateLimit.allowed) {
    const retryAfter = Math.max(1, rateLimit.retry_after_seconds || 60);
    return {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
      },
      body: {
        error:
          "You have reached the maximum of 5 enquiries per hour. Please try again later.",
        code: "rate_limited",
        retry_after_seconds: retryAfter,
      },
    };
  }

  // 3. Reject honeypot traps (bots that fill the visually hidden `website` field).
  const rawWebsite =
    typeof rawBody.website === "string" ? rawBody.website.trim() : "";
  if (rawWebsite.length > 0) {
    return {
      status: 400,
      body: {
        error: "Unable to process enquiry.",
        code: "spam_detected",
      },
    };
  }

  // 4. Independently validate every field server-side using shared Zod v4 schema.
  const parsed = leadSubmissionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "Please correct the highlighted fields and try again.",
        code: "validation_error",
        fieldErrors: extractFieldErrors(parsed.error.issues),
      },
    };
  }

  // 5. Persist via atomic PostgreSQL RPC (24h dedup + conflict detection).
  let result: SubmitLeadResult;
  try {
    result = await deps.submitLeadAtomic({
      fullName: parsed.data.full_name,
      email: parsed.data.email,
      phone: parsed.data.phone,
      companyName: parsed.data.company_name,
      budgetTier: parsed.data.budget_tier,
      message: parsed.data.message,
      sourceIpHash: ipIdentity.ipHash,
      dedupWindowHours: LEAD_DEDUP_WINDOW_HOURS,
    });
  } catch (err) {
    console.error(
      "[lead-intake] submit_lead_atomic RPC failed:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return {
      status: 500,
      body: {
        error: "We could not submit your enquiry right now. Please try again later.",
        code: "internal_error",
      },
    };
  }

  const flaggedForReview = Boolean(result.conflict_lead_id);

  let message =
    "Thank you for reaching out. Your enquiry has been received by our team.";
  if (result.is_duplicate && flaggedForReview) {
    message =
      "We received your enquiry and flagged it for manual review because your email and phone matched separate recent enquiries.";
  } else if (result.is_duplicate) {
    message =
      "We found a recent enquiry from your contact details and added this new message to your existing conversation.";
  }

  // Security decision: expose `flagged_for_review` and `matched_on` to the UI,
  // while keeping the OTHER lead's raw `conflict_lead_id` UUID private in the
  // database for admin review only (prevents cross-customer UUID leakage).
  return {
    status: result.is_duplicate ? 200 : 201,
    body: {
      ok: true,
      reference_id: result.lead_id,
      is_duplicate: result.is_duplicate,
      matched_on: result.matched_on ?? null,
      flagged_for_review: flaggedForReview,
      message,
    },
  };
}
