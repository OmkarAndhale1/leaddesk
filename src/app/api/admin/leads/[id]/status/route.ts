import { after, NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-auth-server";
import {
  fetchLeadDetail,
  updateLeadStatusViaRpc,
} from "@/lib/admin-leads";
import { parseJsonWithSizeLimit } from "@/lib/lead-intake";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import { updateLeadStatusSchema, uuidSchema } from "@/lib/validation";
import { dispatchDueWebhooks } from "@/lib/webhook-worker-server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

const MAX_STATUS_BODY_BYTES = 4 * 1024; // 4 KB

/**
 * Protected atomic lead status transition endpoint.
 * Enforces session auth, Origin/Host verification, and `x-csrf-token` check.
 * Delegates to `update_lead_status_atomic` so status updates, audit history,
 * and `lead.qualified` outbox events commit in a single transaction.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireAdminApiAuth(request, { requireCsrf: true });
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

  const parsedBody = await parseJsonWithSizeLimit(
    request,
    MAX_STATUS_BODY_BYTES
  );
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: parsedBody.error, code: parsedBody.code },
      { status: parsedBody.status, headers: NO_STORE_HEADERS }
    );
  }

  const validation = updateLeadStatusSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return NextResponse.json(
      {
        error: "Please select a valid status and optional note (max 1,000 characters).",
        code: "validation_error",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const supabase = getSupabaseAdminClient();
    const result = await updateLeadStatusViaRpc(supabase, {
      leadId: idCheck.data,
      newStatus: validation.data.status,
      changedBy: "admin",
      note: validation.data.note,
    });

    if (!result.found) {
      return NextResponse.json(
        { error: "Lead not found.", code: "not_found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const detail = await fetchLeadDetail(supabase, idCheck.data);

    // Best-effort fast-path delivery after response finishes. Durable retries
    // and crash recovery remain handled by POST /api/cron/webhooks.
    if (result.webhook_event_id && process.env.QUALIFIED_WEBHOOK_URL?.trim()) {
      const eventId = result.webhook_event_id;
      after(async () => {
        try {
          await dispatchDueWebhooks({ batchSize: 1, eventId });
        } catch (err) {
          console.error(
            "[api/admin/leads/[id]/status] Best-effort webhook dispatch failed:",
            err instanceof Error ? err.name : "unknown_error"
          );
        }
      });
    }

    return NextResponse.json(
      {
        ok: true,
        changed: result.changed,
        from_status: result.from_status ?? null,
        to_status: result.to_status ?? validation.data.status,
        qualification_count: result.qualification_count ?? null,
        webhook_event_created: Boolean(result.webhook_event_id),
        detail,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error(
      "[api/admin/leads/[id]/status] Failed to update status:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return NextResponse.json(
      {
        error: "Unable to update lead status right now. Please try again.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
