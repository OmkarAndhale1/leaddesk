import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BudgetTier,
  EnquiryMessage,
  Lead,
  LeadDetail,
  LeadStats,
  LeadStatus,
  LeadStatusHistoryEntry,
  PaginatedLeadsResponse,
  UpdateLeadStatusResult,
  WebhookEvent,
} from "@/lib/types";
import { leadQuerySchema, type LeadQueryParams } from "@/lib/validation";

/**
 * Explicit column projections that intentionally omit internal security fields
 * such as `source_ip_hash`.
 */
export const PUBLIC_LEAD_COLUMNS =
  "id, full_name, email, email_normalized, phone, company_name, budget_tier, message, status, submission_count, qualification_count, first_submitted_at, last_submitted_at, created_at, updated_at";

export const PUBLIC_MESSAGE_COLUMNS =
  "id, lead_id, message, submitted_name, submitted_email, submitted_phone, submitted_company, submitted_budget_tier, is_duplicate, matched_on, conflict_lead_id, created_at";

export const PUBLIC_STATUS_HISTORY_COLUMNS =
  "id, lead_id, from_status, to_status, changed_by, note, changed_at";

export const PUBLIC_WEBHOOK_EVENT_COLUMNS =
  "id, lead_id, event_type, idempotency_key, status, attempt_count, max_attempts, next_attempt_at, locked_at, delivered_at, last_error, created_at, updated_at";

export const EXPORT_BATCH_SIZE = 500;
export const EXPORT_MAX_ROWS = 50_000;

/**
 * Sanitizes free-text search input before embedding into a PostgREST `.or(...)`
 * `ilike` filter. Strips filter-syntax metacharacters (`,`, `(`, `)`, `"`, `'`,
 * `\`, `*`) and escapes SQL LIKE wildcards (`%`, `_`) so users cannot inject
 * filter clauses or trigger unbounded wildcard scans.
 */
export function sanitizePostgrestSearchTerm(raw: string): string {
  return raw
    .trim()
    .slice(0, 100)
    .replace(/[,()"'\\*]/g, "")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .trim();
}

export interface LeadFilterParams {
  search: string;
  budget?: BudgetTier;
  status?: LeadStatus;
  page: number;
  page_size: number;
}

/**
 * Validates URL query parameters using the shared Zod v4 `leadQuerySchema`.
 * Treats empty strings for `budget` / `status` as unset filters.
 */
export function parseLeadQueryFromUrl(
  url: URL
):
  | { ok: true; filters: LeadFilterParams }
  | { ok: false; error: string } {
  const rawBudget = url.searchParams.get("budget")?.trim();
  const rawStatus = url.searchParams.get("status")?.trim();
  const rawSearch = url.searchParams.get("search") ?? "";
  const rawPage = url.searchParams.get("page") ?? undefined;
  const rawPageSize = url.searchParams.get("page_size") ?? undefined;

  const parsed = leadQuerySchema.safeParse({
    search: rawSearch,
    budget: rawBudget ? rawBudget : undefined,
    status: rawStatus ? rawStatus : undefined,
    page: rawPage,
    page_size: rawPageSize,
  });

  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid filter or pagination parameters.",
    };
  }

  return {
    ok: true,
    filters: parsed.data satisfies LeadQueryParams,
  };
}

/**
 * Applies shared search, budget, and status filters to a Supabase query builder.
 * Always orders newest-first deterministically (`last_submitted_at desc, id desc`).
 */
function applyLeadFilters(
  supabase: SupabaseClient,
  filters: Pick<LeadFilterParams, "search" | "budget" | "status">,
  options: { count?: "exact" } = {}
) {
  let query = supabase
    .from("leads")
    .select(PUBLIC_LEAD_COLUMNS, options.count ? { count: "exact" } : undefined)
    .order("last_submitted_at", { ascending: false })
    .order("id", { ascending: false });

  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  if (filters.budget) {
    query = query.eq("budget_tier", filters.budget);
  }

  const safeSearch = sanitizePostgrestSearchTerm(filters.search);
  if (safeSearch.length > 0) {
    const pattern = `%${safeSearch}%`;
    query = query.or(
      `full_name.ilike.${pattern},email.ilike.${pattern},phone.ilike.${pattern}`
    );
  }

  return query;
}

/**
 * Fetches one server-paginated page of filtered leads plus live KPI counts.
 */
export async function fetchFilteredLeads(
  supabase: SupabaseClient,
  filters: LeadFilterParams
): Promise<PaginatedLeadsResponse> {
  const from = (filters.page - 1) * filters.page_size;
  const to = from + filters.page_size - 1;

  const [leadsRes, statsRes] = await Promise.all([
    applyLeadFilters(supabase, filters, { count: "exact" }).range(from, to),
    supabase.rpc("get_lead_stats"),
  ]);

  if (leadsRes.error) {
    throw new Error(leadsRes.error.code ?? "fetch_leads_error");
  }
  if (statsRes.error || !statsRes.data) {
    throw new Error(statsRes.error?.code ?? "fetch_stats_error");
  }

  const total = leadsRes.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / filters.page_size));

  return {
    items: (leadsRes.data ?? []) as Lead[],
    total,
    page: filters.page,
    page_size: filters.page_size,
    total_pages: totalPages,
    stats: statsRes.data as LeadStats,
  };
}

/**
 * Fetches ALL leads matching the current filters (ignoring pagination) in
 * deterministic batches up to `maxRows` for CSV export.
 */
export async function fetchAllFilteredLeadsForExport(
  fetchBatch: (from: number, to: number) => Promise<Lead[]>,
  options: { batchSize?: number; maxRows?: number } = {}
): Promise<{ leads: Lead[]; truncated: boolean }> {
  const batchSize = options.batchSize ?? EXPORT_BATCH_SIZE;
  const maxRows = options.maxRows ?? EXPORT_MAX_ROWS;
  // Probe up to maxRows + 1 rows so we accurately detect genuine truncation
  // without falsely flagging an export that contains exactly maxRows rows.
  const probeLimit = maxRows + 1;
  const collected: Lead[] = [];
  let offset = 0;

  while (collected.length < probeLimit) {
    const remaining = probeLimit - collected.length;
    const take = Math.min(batchSize, remaining);
    const batch = await fetchBatch(offset, offset + take - 1);

    if (batch.length === 0) {
      break;
    }

    collected.push(...batch);
    offset += batch.length;

    if (batch.length < take) {
      break;
    }
  }

  const truncated = collected.length > maxRows;
  return {
    leads: truncated ? collected.slice(0, maxRows) : collected,
    truncated,
  };
}

export async function exportFilteredLeadsFromSupabase(
  supabase: SupabaseClient,
  filters: Pick<LeadFilterParams, "search" | "budget" | "status">
): Promise<{ leads: Lead[]; truncated: boolean }> {
  return fetchAllFilteredLeadsForExport(async (from, to) => {
    const { data, error } = await applyLeadFilters(supabase, filters).range(
      from,
      to
    );
    if (error) {
      throw new Error(error.code ?? "export_leads_error");
    }
    return (data ?? []) as Lead[];
  });
}

/**
 * Loads a single lead with its complete enquiry message history, status audit
 * history, and read-only qualified webhook outbox metadata.
 */
export async function fetchLeadDetail(
  supabase: SupabaseClient,
  leadId: string
): Promise<LeadDetail | null> {
  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select(PUBLIC_LEAD_COLUMNS)
    .eq("id", leadId)
    .maybeSingle();

  if (leadError) {
    throw new Error(leadError.code ?? "fetch_lead_detail_error");
  }
  if (!lead) {
    return null;
  }

  const [messagesRes, historyRes, eventsRes] = await Promise.all([
    supabase
      .from("enquiry_messages")
      .select(PUBLIC_MESSAGE_COLUMNS)
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false }),
    supabase
      .from("lead_status_history")
      .select(PUBLIC_STATUS_HISTORY_COLUMNS)
      .eq("lead_id", leadId)
      .order("changed_at", { ascending: false }),
    supabase
      .from("webhook_events")
      .select(PUBLIC_WEBHOOK_EVENT_COLUMNS)
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false }),
  ]);

  if (messagesRes.error || historyRes.error || eventsRes.error) {
    throw new Error("fetch_lead_relations_error");
  }

  return {
    ...(lead as Lead),
    messages: (messagesRes.data ?? []) as EnquiryMessage[],
    status_history: (historyRes.data ?? []) as LeadStatusHistoryEntry[],
    webhook_events: (eventsRes.data ?? []) as WebhookEvent[],
  };
}

/**
 * Updates a lead's status atomically using the existing PostgreSQL RPC
 * `update_lead_status_atomic`, preserving row locking, status history, no-op
 * handling, and transactional qualified webhook outbox event creation.
 */
export async function updateLeadStatusViaRpc(
  supabase: SupabaseClient,
  params: {
    leadId: string;
    newStatus: LeadStatus;
    changedBy?: string;
    note?: string;
  }
): Promise<UpdateLeadStatusResult> {
  const { data, error } = await supabase.rpc("update_lead_status_atomic", {
    p_lead_id: params.leadId,
    p_new_status: params.newStatus,
    p_changed_by: params.changedBy ?? "admin",
    p_note: params.note ?? null,
    p_max_attempts: 5,
  });

  if (error || !data) {
    throw new Error(error?.code ?? "update_lead_status_rpc_error");
  }

  return data as UpdateLeadStatusResult;
}
