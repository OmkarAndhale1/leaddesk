import { NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-auth-server";
import {
  exportFilteredLeadsFromSupabase,
  parseLeadQueryFromUrl,
} from "@/lib/admin-leads";
import { buildLeadsCsv, getCsvExportFilename } from "@/lib/csv";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Protected CSV export endpoint. Exports ALL leads matching the active search,
 * budget, and status filters (not just the current page) with formula-injection
 * neutralization and RFC 4180 escaping.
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
    const { leads, truncated } = await exportFilteredLeadsFromSupabase(
      supabase,
      {
        search: parsed.filters.search,
        budget: parsed.filters.budget,
        status: parsed.filters.status,
      }
    );

    const csv = buildLeadsCsv(leads);
    const filename = getCsvExportFilename();

    const headers: Record<string, string> = {
      ...NO_STORE_HEADERS,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "X-Export-Row-Count": String(leads.length),
    };
    if (truncated) {
      headers["X-Export-Truncated"] = "true";
    }

    // Prefix UTF-8 BOM so Excel renders the ₹ symbol cleanly.
    return new NextResponse(`\uFEFF${csv}`, {
      status: 200,
      headers,
    });
  } catch (err) {
    console.error(
      "[api/admin/leads/export] Failed to export CSV:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return NextResponse.json(
      {
        error: "Unable to export leads right now. Please try again.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
