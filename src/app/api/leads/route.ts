import { NextResponse } from "next/server";
import {
  parseJsonWithSizeLimit,
  processLeadSubmission,
} from "@/lib/lead-intake";
import { getSupabaseAdminClient, ServerConfigError } from "@/lib/supabase-admin";
import type { RateLimitResult, SubmitLeadResult } from "@/lib/types";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Public lead submission endpoint.
 * Enforces payload size limit, trusted-proxy IP hashing, DB-backed 5/hr rate
 * limiting, honeypot rejection, independent Zod v4 validation, and atomic
 * 24-hour deduplication via Supabase PostgreSQL RPCs.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const parsedBody = await parseJsonWithSizeLimit(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: parsedBody.error, code: parsedBody.code },
      { status: parsedBody.status, headers: NO_STORE_HEADERS }
    );
  }

  let supabase;
  try {
    supabase = getSupabaseAdminClient();
  } catch (err) {
    if (err instanceof ServerConfigError) {
      console.error("[api/leads] Missing or invalid server Supabase config");
    } else {
      console.error("[api/leads] Failed to initialize Supabase client");
    }
    return NextResponse.json(
      {
        error: "Service is temporarily unavailable. Please try again later.",
        code: "server_config_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const outcome = await processLeadSubmission(parsedBody.data, request.headers, {
    checkRateLimit: async ({ bucketKey, maxHits, windowSeconds }) => {
      const { data, error } = await supabase.rpc("check_rate_limit", {
        p_bucket_key: bucketKey,
        p_max_hits: maxHits,
        p_window_seconds: windowSeconds,
      });
      if (error || !data) {
        throw new Error(error?.code ?? "rate_limit_rpc_error");
      }
      return data as RateLimitResult;
    },
    submitLeadAtomic: async (params) => {
      const { data, error } = await supabase.rpc("submit_lead_atomic", {
        p_full_name: params.fullName,
        p_email: params.email,
        p_phone: params.phone,
        p_company_name: params.companyName,
        p_budget_tier: params.budgetTier,
        p_message: params.message,
        p_source_ip_hash: params.sourceIpHash,
        p_dedup_window_hours: params.dedupWindowHours,
      });
      if (error || !data) {
        throw new Error(error?.code ?? "submit_lead_rpc_error");
      }
      return data as SubmitLeadResult;
    },
  });

  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(outcome.headers ?? {}),
    },
  });
}
