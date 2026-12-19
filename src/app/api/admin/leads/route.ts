import { NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-auth-server";
import {
  fetchFilteredLeads,
  parseLeadQueryFromUrl,
} from "@/lib/admin-leads";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Protected paginated leads listing with combined search, budget, and status
 * filters plus live aggregate KPI counts from `get_lead_stats()`.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAdminApiAuth(request, { requireCsrf: false });
  if (!auth.authorized) {
    return auth.response;
  }

  const parsed = parseLeadQueryFromUrl(new URL(request.url));
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, code: "invalid_query" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const supabase = getSupabaseAdminClient();
    const result = await fetchFilteredLeads(supabase, parsed.filters);
    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    console.error(
      "[api/admin/leads] Failed to fetch leads:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return NextResponse.json(
      {
        error: "Unable to load leads right now. Please try again.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
