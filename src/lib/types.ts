/**
 * Shared domain types and constants for LeadDesk.
 * Kept framework-agnostic so both client components and server routes use
 * the exact same canonical values matching the PostgreSQL CHECK constraints.
 */

export const LEAD_STATUSES = [
  "new",
  "contacted",
  "qualified",
  "lost",
] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  lost: "Lost",
};

export const BUDGET_TIERS = [
  "under_50k",
  "50k_to_2l",
  "2l_to_5l",
  "5l_to_10l",
  "above_10l",
] as const;

export type BudgetTier = (typeof BUDGET_TIERS)[number];

export const BUDGET_TIER_OPTIONS: ReadonlyArray<{
  value: BudgetTier;
  label: string;
}> = [
  { value: "under_50k", label: "Under ₹50,000" },
  { value: "50k_to_2l", label: "₹50,000–₹2 lakh" },
  { value: "2l_to_5l", label: "₹2–5 lakh" },
  { value: "5l_to_10l", label: "₹5–10 lakh" },
  { value: "above_10l", label: "Above ₹10 lakh" },
];

export const BUDGET_TIER_LABELS: Record<BudgetTier, string> = {
  under_50k: "Under ₹50,000",
  "50k_to_2l": "₹50,000–₹2 lakh",
  "2l_to_5l": "₹2–5 lakh",
  "5l_to_10l": "₹5–10 lakh",
  above_10l: "Above ₹10 lakh",
};

export const WEBHOOK_EVENT_STATUSES = [
  "pending",
  "processing",
  "delivered",
  "failed",
  "dead_letter",
] as const;

export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number];

export interface Lead {
  id: string;
  full_name: string;
  email: string;
  email_normalized: string;
  phone: string;
  company_name: string;
  budget_tier: BudgetTier;
  message: string;
  status: LeadStatus;
  submission_count: number;
  qualification_count: number;
  first_submitted_at: string;
  last_submitted_at: string;
  created_at: string;
  updated_at: string;
}

export interface EnquiryMessage {
  id: string;
  lead_id: string;
  message: string;
  submitted_name: string;
  submitted_email: string;
  submitted_phone: string;
  submitted_company: string;
  submitted_budget_tier: BudgetTier;
  is_duplicate: boolean;
  matched_on: "email" | "phone" | "both" | null;
  conflict_lead_id: string | null;
  created_at: string;
}

export interface LeadStatusHistoryEntry {
  id: string;
  lead_id: string;
  from_status: LeadStatus | null;
  to_status: LeadStatus;
  changed_by: string;
  note: string | null;
  changed_at: string;
}

export interface WebhookEvent {
  id: string;
  lead_id: string;
  event_type: "lead.qualified";
  idempotency_key: string;
  payload: Record<string, unknown>;
  status: WebhookEventStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string;
  locked_at: string | null;
  delivered_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookAttempt {
  id: string;
  event_id: string;
  attempt_number: number;
  request_url: string;
  http_status: number | null;
  response_body: string | null;
  error_message: string | null;
  duration_ms: number | null;
  succeeded: boolean;
  attempted_at: string;
}

export interface LeadStats {
  total: number;
  new: number;
  contacted: number;
  qualified: number;
  lost: number;
}

export interface LeadDetail extends Lead {
  messages: EnquiryMessage[];
  status_history: LeadStatusHistoryEntry[];
  webhook_events: Array<WebhookEvent & { attempts?: WebhookAttempt[] }>;
}

export interface PaginatedLeadsResponse {
  items: Lead[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  stats: LeadStats;
}

export interface SubmitLeadResult {
  lead_id: string;
  message_id: string;
  is_duplicate: boolean;
  matched_on: "email" | "phone" | "both" | null;
  conflict_lead_id: string | null;
  submission_count: number;
  status: LeadStatus;
  last_submitted_at: string;
}

export interface RateLimitResult {
  allowed: boolean;
  current_count: number;
  remaining: number;
  retry_after_seconds: number;
}

export interface UpdateLeadStatusResult {
  found: boolean;
  changed: boolean;
  lead_id?: string;
  history_id?: string;
  from_status?: LeadStatus;
  to_status?: LeadStatus;
  qualification_count?: number;
  webhook_event_id?: string | null;
  idempotency_key?: string | null;
  changed_at?: string;
}

export interface DailySummaryResponse {
  date: string;
  timezone: "Asia/Kolkata";
  window_start: string;
  window_end: string;
  total_leads_created: number;
  leads_by_status: Record<LeadStatus, number>;
  leads_by_budget: Record<BudgetTier, number>;
  status_transitions: {
    total: number;
    by_to_status: Record<LeadStatus, number>;
    by_pair: Record<string, number>;
  };
}
