import { NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/cron-auth";
import { generateDailySummary } from "@/lib/daily-summary";
import { parseJsonWithSizeLimit } from "@/lib/lead-intake";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Shared handler for both `GET` (Vercel Cron default) and `POST` invocations.
 * Never reads `CRON_SECRET` from query parameters; requires `x-cron-secret`
 * or `Authorization: Bearer <CRON_SECRET>`.
 */
async function handleDailySummaryRequest(
  request: Request
): Promise<NextResponse> {
  const auth = verifyCronRequest(request.headers);
  if (!auth.authorized) {
    return NextResponse.json(auth.body, {
      status: auth.status,
      headers: NO_STORE_HEADERS,
    });
  }

  let rawBody: Record<string, unknown> = {};
  if (request.method === "GET") {
    const url = new URL(request.url);
    const dateParam = url.searchParams.get("date");
    if (dateParam !== null) {
      rawBody = { date: dateParam };
    }
  } else {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      const parsedBody = await parseJsonWithSizeLimit(request, 1024, {
        allowEmpty: true,
      });
      if (!parsedBody.ok) {
        return NextResponse.json(
          { error: parsedBody.error, code: parsedBody.code },
          { status: parsedBody.status, headers: NO_STORE_HEADERS }
        );
      }
      rawBody = parsedBody.data;
    }
  }

  let supabase;
  try {
    supabase = getSupabaseAdminClient();
  } catch {
    console.error("[api/cron/daily] Missing or invalid server configuration");
    return NextResponse.json(
      {
        error: "Reporting service is temporarily unavailable.",
        code: "server_config_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const outcome = await generateDailySummary(rawBody, async (targetDate) => {
    const { data, error } = await supabase.rpc("get_daily_summary", {
      p_target_date: targetDate,
    });
    if (error) {
      throw new Error(error.code ?? "daily_summary_rpc_error");
    }
    return data;
  });

  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: NO_STORE_HEADERS,
  });
}

/**
 * Secret-protected daily reporting endpoint (GET — compatible with Vercel Cron).
 * Uses PostgreSQL `get_daily_summary(p_target_date)` in `Asia/Kolkata` timezone.
 */
export async function GET(request: Request): Promise<NextResponse> {
  return handleDailySummaryRequest(request);
}

/**
 * Secret-protected daily reporting endpoint (POST).
 * Uses PostgreSQL `get_daily_summary(p_target_date)` in `Asia/Kolkata` timezone.
 */
export async function POST(request: Request): Promise<NextResponse> {
  return handleDailySummaryRequest(request);
}
