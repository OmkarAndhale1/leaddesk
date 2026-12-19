import { NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-auth-server";
import { fetchLeadDetail } from "@/lib/admin-leads";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import { uuidSchema } from "@/lib/validation";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Protected lead detail endpoint returning lead info, enquiry message history,
 * status change history, and read-only webhook outbox metadata.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireAdminApiAuth(request, { requireCsrf: false });
  if (!auth.authorized) {
    return auth.response;
  }

  const { id } = await context.params;
  const idCheck = uuidSchema.safeParse(id);
  if (!idCheck.success) {
    return NextResponse.json(
      { error: "Invalid lead identifier.", code: "invalid_id" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const supabase = getSupabaseAdminClient();
    const detail = await fetchLeadDetail(supabase, idCheck.data);
    if (!detail) {
      return NextResponse.json(
        { error: "Lead not found.", code: "not_found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(detail, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    console.error(
      "[api/admin/leads/[id]] Failed to load lead detail:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return NextResponse.json(
      {
        error: "Unable to load lead details right now. Please try again.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
