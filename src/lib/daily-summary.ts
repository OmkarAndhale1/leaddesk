import { z } from "zod";
import type { DailySummaryResponse } from "@/lib/types";

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates an optional calendar date string (`YYYY-MM-DD`) and rejects
 * impossible dates such as `2026-02-31`.
 */
export function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export const dailySummaryRequestSchema = z.object({
  date: z
    .string()
    .trim()
    .refine(isValidIsoCalendarDate, "Date must be a valid YYYY-MM-DD calendar date.")
    .optional(),
});

const statusCountsSchema = z.object({
  new: z.number().int().nonnegative(),
  contacted: z.number().int().nonnegative(),
  qualified: z.number().int().nonnegative(),
  lost: z.number().int().nonnegative(),
});

const budgetCountsSchema = z.object({
  under_50k: z.number().int().nonnegative(),
  "50k_to_2l": z.number().int().nonnegative(),
  "2l_to_5l": z.number().int().nonnegative(),
  "5l_to_10l": z.number().int().nonnegative(),
  above_10l: z.number().int().nonnegative(),
});

export const dailySummaryResponseSchema = z.object({
  date: z.string().regex(ISO_DATE_REGEX),
  timezone: z.literal("Asia/Kolkata"),
  window_start: z.string().min(1),
  window_end: z.string().min(1),
  total_leads_created: z.number().int().nonnegative(),
  leads_by_status: statusCountsSchema,
  leads_by_budget: budgetCountsSchema,
  status_transitions: z.object({
    total: z.number().int().nonnegative(),
    by_to_status: statusCountsSchema,
    by_pair: z.record(z.string(), z.number().int().nonnegative()),
  }),
});

export interface DailySummaryOutcome {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Validates optional target date and calls the provided `get_daily_summary`
 * RPC delegate, verifying the response matches our canonical schema.
 */
export async function generateDailySummary(
  rawBody: Record<string, unknown>,
  fetchSummary: (targetDate: string | null) => Promise<unknown>
): Promise<DailySummaryOutcome> {
  const parsedInput = dailySummaryRequestSchema.safeParse(rawBody);
  if (!parsedInput.success) {
    return {
      status: 400,
      body: {
        error: "Invalid date parameter. Expected YYYY-MM-DD.",
        code: "invalid_date",
      },
    };
  }

  let rawSummary: unknown;
  try {
    rawSummary = await fetchSummary(parsedInput.data.date ?? null);
  } catch (err) {
    console.error(
      "[cron-daily] get_daily_summary RPC failed:",
      err instanceof Error ? err.name : "unknown_error"
    );
    return {
      status: 500,
      body: {
        error: "Unable to generate daily summary right now.",
        code: "internal_error",
      },
    };
  }

  const parsedSummary = dailySummaryResponseSchema.safeParse(rawSummary);
  if (!parsedSummary.success) {
    console.error("[cron-daily] Unexpected get_daily_summary response shape");
    return {
      status: 500,
      body: {
        error: "Unable to generate daily summary right now.",
        code: "invalid_summary_response",
      },
    };
  }

  const summary: DailySummaryResponse = parsedSummary.data;
  return {
    status: 200,
    body: {
      ok: true,
      summary,
    },
  };
}
