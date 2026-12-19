import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyCronRequest } from "@/lib/cron-auth";
import { parseJsonWithSizeLimit } from "@/lib/lead-intake";
import { dispatchDueWebhooks } from "@/lib/webhook-worker-server";
import { WEBHOOK_DEFAULT_BATCH_SIZE, WEBHOOK_MAX_BATCH_SIZE } from "@/lib/webhook-worker";
import { uuidSchema } from "@/lib/validation";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

// Compatible with serverless deployments supporting route-level duration caps.
export const maxDuration = 60;

const webhookTriggerSchema = z.object({
  batch_size: z.number().int().min(1).max(WEBHOOK_MAX_BATCH_SIZE).optional(),
  event_id: uuidSchema.optional(),
});

/**
 * Secret-protected webhook delivery worker trigger.
 * Claims due `pending`, `failed`, or stale `processing` rows atomically using
 * `claim_due_webhook_events()` and records every attempt via
 * `record_webhook_attempt()`.
 *
 * Authentication: `x-cron-secret: <CRON_SECRET>` or
 * `Authorization: Bearer <CRON_SECRET>`.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = verifyCronRequest(request.headers);
  if (!auth.authorized) {
    return NextResponse.json(auth.body, {
      status: auth.status,
      headers: NO_STORE_HEADERS,
    });
  }

  let options: { batchSize?: number; eventId?: string | null } = {
    batchSize: WEBHOOK_DEFAULT_BATCH_SIZE,
  };

  // Allow an empty body (standard cron POST) or a small validated JSON payload.
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.toLowerCase().includes("application/json")) {
    const parsedBody = await parseJsonWithSizeLimit(request, 2048, {
      allowEmpty: true,
    });
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error, code: parsedBody.code },
        { status: parsedBody.status, headers: NO_STORE_HEADERS }
      );
    }

    const validated = webhookTriggerSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return NextResponse.json(
        { error: "Invalid worker trigger parameters.", code: "validation_error" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    options = {
      batchSize: validated.data.batch_size ?? WEBHOOK_DEFAULT_BATCH_SIZE,
      eventId: validated.data.event_id ?? null,
    };
  }

  try {
    const result = await dispatchDueWebhooks(options);
    if (!result.configured) {
      return NextResponse.json(
        {
          ok: false,
          error: result.config_error ?? "Webhook destination is not configured.",
          code: "webhook_not_configured",
          ...result,
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { ok: true, ...result },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error(
      "[api/cron/webhooks] Worker batch failed:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return NextResponse.json(
      {
        error: "Webhook worker encountered an error.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
