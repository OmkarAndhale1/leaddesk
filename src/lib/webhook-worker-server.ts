import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import type { WebhookEvent } from "@/lib/types";
import {
  runWebhookWorkerBatch,
  type RecordWebhookAttemptOutput,
  type WebhookBatchResult,
  type WebhookWorkerDeps,
} from "@/lib/webhook-worker";

/**
 * Wires the webhook delivery worker to the live Supabase PostgreSQL RPCs
 * (`claim_due_webhook_events` and `record_webhook_attempt`). Server-only.
 */
export function createSupabaseWebhookWorkerDeps(): WebhookWorkerDeps {
  const supabase = getSupabaseAdminClient();

  return {
    claimDueEvents: async ({ batchSize, staleLockSeconds, eventId }) => {
      const { data, error } = await supabase.rpc("claim_due_webhook_events", {
        p_batch_size: batchSize,
        p_stale_lock_seconds: staleLockSeconds,
        p_event_id: eventId ?? null,
      });
      if (error) {
        throw new Error(error.code ?? "claim_webhook_events_rpc_error");
      }
      return (data ?? []) as WebhookEvent[];
    },

    recordAttempt: async (params) => {
      const { data, error } = await supabase.rpc("record_webhook_attempt", {
        p_event_id: params.eventId,
        p_attempt_number: params.attemptNumber,
        p_request_url: params.requestUrl,
        p_succeeded: params.succeeded,
        p_http_status: params.httpStatus,
        p_response_body: params.responseBody,
        p_error_message: params.errorMessage,
        p_duration_ms: params.durationMs,
        p_retry_delay_seconds: params.retryDelaySeconds,
        p_force_dead_letter: params.forceDeadLetter,
      });
      if (error || !data) {
        throw new Error(error?.code ?? "record_webhook_attempt_rpc_error");
      }
      return data as RecordWebhookAttemptOutput;
    },
  };
}

export async function dispatchDueWebhooks(
  options: { batchSize?: number; eventId?: string | null } = {}
): Promise<WebhookBatchResult> {
  const deps = createSupabaseWebhookWorkerDeps();
  return runWebhookWorkerBatch(deps, options);
}
