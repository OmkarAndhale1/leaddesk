-- LeadDesk Initial Schema, Atomic Functions & Deny-by-Default RLS
-- Target: Supabase PostgreSQL (PostgreSQL 15+)
--
-- Security model:
--   All database access happens server-side using the Supabase service_role key
--   inside Next.js Route Handlers. Both `anon` and `authenticated` roles have
--   all table and function privileges revoked, and RLS is enabled on every
--   table with no permissive policies (deny-by-default).

begin;

-- ---------------------------------------------------------------------------
-- Shared trigger helper for updated_at columns
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. leads
-- ---------------------------------------------------------------------------
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  email text not null,
  email_normalized text generated always as (lower(btrim(email))) stored,
  phone text not null,
  company_name text not null,
  budget_tier text not null,
  message text not null,
  status text not null default 'new',
  submission_count integer not null default 1,
  qualification_count integer not null default 0,
  source_ip_hash text,
  first_submitted_at timestamptz not null default now(),
  last_submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint leads_full_name_len_chk check (char_length(btrim(full_name)) between 2 and 120),
  constraint leads_email_len_chk check (char_length(btrim(email)) between 3 and 254),
  constraint leads_phone_in_chk check (phone ~ '^[6-9][0-9]{9}$'),
  constraint leads_company_len_chk check (char_length(btrim(company_name)) between 1 and 160),
  constraint leads_budget_tier_chk check (
    budget_tier in ('under_50k', '50k_to_2l', '2l_to_5l', '5l_to_10l', 'above_10l')
  ),
  constraint leads_message_len_chk check (char_length(btrim(message)) between 1 and 4000),
  constraint leads_status_chk check (
    status in ('new', 'contacted', 'qualified', 'lost')
  ),
  constraint leads_submission_count_chk check (submission_count >= 1),
  constraint leads_qualification_count_chk check (qualification_count >= 0),
  constraint leads_source_ip_hash_chk check (
    source_ip_hash is null or source_ip_hash ~ '^[0-9a-f]{64}$'
  )
);

-- NOTE: email_normalized and phone are intentionally NOT unique because a
-- repeat enquiry arriving AFTER the 24-hour dedup window creates a new lead.
create index if not exists leads_last_submitted_idx
  on public.leads (last_submitted_at desc, id desc);
create index if not exists leads_created_at_idx
  on public.leads (created_at desc);
create index if not exists leads_status_last_submitted_idx
  on public.leads (status, last_submitted_at desc);
create index if not exists leads_budget_last_submitted_idx
  on public.leads (budget_tier, last_submitted_at desc);
create index if not exists leads_email_norm_last_submitted_idx
  on public.leads (email_normalized, last_submitted_at desc);
create index if not exists leads_phone_last_submitted_idx
  on public.leads (phone, last_submitted_at desc);

drop trigger if exists trg_leads_set_updated_at on public.leads;
create trigger trg_leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. enquiry_messages (append-only message history per lead)
-- ---------------------------------------------------------------------------
create table if not exists public.enquiry_messages (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  message text not null,
  submitted_name text not null,
  submitted_email text not null,
  submitted_phone text not null,
  submitted_company text not null,
  submitted_budget_tier text not null,
  source_ip_hash text,
  is_duplicate boolean not null default false,
  matched_on text,
  conflict_lead_id uuid references public.leads(id) on delete set null,
  created_at timestamptz not null default now(),

  constraint enquiry_messages_message_len_chk check (char_length(btrim(message)) between 1 and 4000),
  constraint enquiry_messages_phone_in_chk check (submitted_phone ~ '^[6-9][0-9]{9}$'),
  constraint enquiry_messages_budget_chk check (
    submitted_budget_tier in ('under_50k', '50k_to_2l', '2l_to_5l', '5l_to_10l', 'above_10l')
  ),
  constraint enquiry_messages_ip_hash_chk check (
    source_ip_hash is null or source_ip_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint enquiry_messages_matched_on_chk check (
    matched_on is null or matched_on in ('email', 'phone', 'both')
  )
);

create index if not exists enquiry_messages_lead_created_idx
  on public.enquiry_messages (lead_id, created_at desc);
create index if not exists enquiry_messages_conflict_idx
  on public.enquiry_messages (conflict_lead_id, created_at desc)
  where conflict_lead_id is not null;

-- ---------------------------------------------------------------------------
-- 3. lead_status_history (immutable audit trail of every status change)
-- ---------------------------------------------------------------------------
create table if not exists public.lead_status_history (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  from_status text,
  to_status text not null,
  changed_by text not null default 'admin',
  note text,
  changed_at timestamptz not null default now(),

  constraint lead_status_history_from_chk check (
    from_status is null or from_status in ('new', 'contacted', 'qualified', 'lost')
  ),
  constraint lead_status_history_to_chk check (
    to_status in ('new', 'contacted', 'qualified', 'lost')
  ),
  constraint lead_status_history_changed_by_len_chk check (
    char_length(btrim(changed_by)) between 1 and 80
  ),
  constraint lead_status_history_note_len_chk check (
    note is null or char_length(note) <= 1000
  )
);

create index if not exists lead_status_history_lead_changed_idx
  on public.lead_status_history (lead_id, changed_at desc);
create index if not exists lead_status_history_changed_status_idx
  on public.lead_status_history (changed_at desc, to_status);

-- ---------------------------------------------------------------------------
-- 4. webhook_events (transactional outbox for qualified leads)
-- ---------------------------------------------------------------------------
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  event_type text not null default 'lead.qualified',
  idempotency_key text not null unique,
  payload jsonb not null,
  status text not null default 'pending',
  attempt_count integer not null default 0,
  max_attempts integer not null default 5,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint webhook_events_type_chk check (event_type in ('lead.qualified')),
  constraint webhook_events_idempotency_len_chk check (char_length(btrim(idempotency_key)) between 8 and 200),
  constraint webhook_events_status_chk check (
    status in ('pending', 'processing', 'delivered', 'failed', 'dead_letter')
  ),
  constraint webhook_events_attempt_count_chk check (attempt_count >= 0),
  constraint webhook_events_max_attempts_chk check (max_attempts between 1 and 20),
  constraint webhook_events_last_error_len_chk check (
    last_error is null or char_length(last_error) <= 2000
  )
);

create index if not exists webhook_events_due_idx
  on public.webhook_events (next_attempt_at asc)
  where status in ('pending', 'failed');
create index if not exists webhook_events_stale_lock_idx
  on public.webhook_events (locked_at asc)
  where status = 'processing';
create index if not exists webhook_events_lead_created_idx
  on public.webhook_events (lead_id, created_at desc);
create index if not exists webhook_events_status_updated_idx
  on public.webhook_events (status, updated_at desc);

drop trigger if exists trg_webhook_events_set_updated_at on public.webhook_events;
create trigger trg_webhook_events_set_updated_at
  before update on public.webhook_events
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. webhook_attempts (per-delivery attempt log)
-- ---------------------------------------------------------------------------
create table if not exists public.webhook_attempts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.webhook_events(id) on delete cascade,
  attempt_number integer not null,
  request_url text not null,
  http_status integer,
  response_body text,
  error_message text,
  duration_ms integer,
  succeeded boolean not null,
  attempted_at timestamptz not null default now(),

  constraint webhook_attempts_event_attempt_uniq unique (event_id, attempt_number),
  constraint webhook_attempts_number_chk check (attempt_number >= 1),
  constraint webhook_attempts_http_status_chk check (
    http_status is null or (http_status between 100 and 599)
  ),
  constraint webhook_attempts_duration_chk check (duration_ms is null or duration_ms >= 0),
  constraint webhook_attempts_response_len_chk check (
    response_body is null or char_length(response_body) <= 2000
  ),
  constraint webhook_attempts_error_len_chk check (
    error_message is null or char_length(error_message) <= 2000
  )
);

create index if not exists webhook_attempts_event_attempted_idx
  on public.webhook_attempts (event_id, attempted_at desc);

-- ---------------------------------------------------------------------------
-- 6. rate_limit_hits (sliding-window DB-backed rate limiter)
-- ---------------------------------------------------------------------------
create table if not exists public.rate_limit_hits (
  id uuid primary key default gen_random_uuid(),
  bucket_key text not null,
  created_at timestamptz not null default now(),

  constraint rate_limit_hits_bucket_len_chk check (char_length(btrim(bucket_key)) between 3 and 200)
);

create index if not exists rate_limit_hits_bucket_created_idx
  on public.rate_limit_hits (bucket_key, created_at desc);

-- ---------------------------------------------------------------------------
-- 7. admin_sessions (revocable opaque sessions; only SHA-256 token hash stored)
-- ---------------------------------------------------------------------------
create table if not exists public.admin_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  csrf_token text not null,
  ip_hash text,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,

  constraint admin_sessions_token_hash_chk check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint admin_sessions_csrf_len_chk check (char_length(csrf_token) between 32 and 128),
  constraint admin_sessions_ip_hash_chk check (
    ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint admin_sessions_ua_len_chk check (user_agent is null or char_length(user_agent) <= 512),
  constraint admin_sessions_expiry_chk check (expires_at > created_at)
);

create index if not exists admin_sessions_active_expiry_idx
  on public.admin_sessions (expires_at)
  where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Atomic RPC 1: submit_lead_atomic
-- Serializes concurrent submissions sharing the same normalized email OR phone
-- via ordered dual transaction-scoped advisory locks (deadlock-free), performs
-- 24-hour duplicate detection, preserves original email/phone on `leads`,
-- detects cross-lead conflicts (email matches Lead A, phone matches Lead B)
-- without auto-merging them, and always appends to enquiry_messages.
--
-- Phase 3 note (source_ip_hash): callers MUST pass HMAC-SHA256(IP_HASH_SECRET,
-- normalizedIp) derived from trusted Vercel proxy headers with IPv6 /64 prefix
-- normalization and a safe fallback bucket when IP headers are absent.
-- ---------------------------------------------------------------------------
create or replace function public.submit_lead_atomic(
  p_full_name text,
  p_email text,
  p_phone text,
  p_company_name text,
  p_budget_tier text,
  p_message text,
  p_source_ip_hash text default null,
  p_dedup_window_hours integer default 24
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_name text;
  v_email text;
  v_email_norm text;
  v_phone text;
  v_company text;
  v_message text;
  v_window interval;
  v_lock_email bigint;
  v_lock_phone bigint;
  v_email_match public.leads%rowtype;
  v_phone_match public.leads%rowtype;
  v_email_found boolean := false;
  v_phone_found boolean := false;
  v_existing_lead public.leads%rowtype;
  v_lead public.leads%rowtype;
  v_message_id uuid;
  v_is_duplicate boolean := false;
  v_matched_on text := null;
  v_conflict_lead_id uuid := null;
begin
  -- Explicit NULL and parameter validation (avoids SQL three-valued logic traps).
  if p_full_name is null or p_email is null or p_phone is null
     or p_company_name is null or p_budget_tier is null or p_message is null then
    raise exception 'Required lead submission parameter cannot be NULL'
      using errcode = '22023';
  end if;

  if p_dedup_window_hours is null or p_dedup_window_hours < 1 or p_dedup_window_hours > 720 then
    raise exception 'Invalid dedup window hours: %', p_dedup_window_hours
      using errcode = '22023';
  end if;

  v_name := btrim(p_full_name);
  v_email := btrim(p_email);
  v_email_norm := lower(btrim(p_email));
  v_phone := btrim(p_phone);
  v_company := btrim(p_company_name);
  v_message := btrim(p_message);
  v_window := make_interval(hours => p_dedup_window_hours);

  -- Acquire advisory locks in deterministic sorted order to prevent deadlocks
  -- when concurrent requests overlap on email or phone.
  v_lock_email := hashtextextended('lead_email:' || v_email_norm, 0);
  v_lock_phone := hashtextextended('lead_phone:' || v_phone, 0);

  if v_lock_email < v_lock_phone then
    perform pg_advisory_xact_lock(v_lock_email);
    perform pg_advisory_xact_lock(v_lock_phone);
  elsif v_lock_phone < v_lock_email then
    perform pg_advisory_xact_lock(v_lock_phone);
    perform pg_advisory_xact_lock(v_lock_email);
  else
    perform pg_advisory_xact_lock(v_lock_email);
  end if;

  -- Check email and phone independently without row locks first to avoid
  -- AB-BA row-lock deadlocks on cross-lead conflicts with disjoint advisory
  -- keys. Only the single chosen target lead row is locked FOR UPDATE below.
  select *
    into v_email_match
  from public.leads
  where email_normalized = v_email_norm
    and last_submitted_at >= (v_now - v_window)
  order by last_submitted_at desc, created_at desc
  limit 1;
  v_email_found := found;

  select *
    into v_phone_match
  from public.leads
  where phone = v_phone
    and last_submitted_at >= (v_now - v_window)
  order by last_submitted_at desc, created_at desc
  limit 1;
  v_phone_found := found;

  if v_email_found and v_phone_found then
    v_is_duplicate := true;
    if v_email_match.id = v_phone_match.id then
      v_existing_lead := v_email_match;
      v_matched_on := 'both';
    else
      -- Cross-lead conflict: email matches Lead A, phone matches Lead B.
      -- Never merge them; attach to the more recently submitted lead and flag
      -- the other lead ID for admin review.
      if v_email_match.last_submitted_at >= v_phone_match.last_submitted_at then
        v_existing_lead := v_email_match;
        v_matched_on := 'email';
        v_conflict_lead_id := v_phone_match.id;
      else
        v_existing_lead := v_phone_match;
        v_matched_on := 'phone';
        v_conflict_lead_id := v_email_match.id;
      end if;
    end if;
  elsif v_email_found then
    v_is_duplicate := true;
    v_existing_lead := v_email_match;
    v_matched_on := 'email';
  elsif v_phone_found then
    v_is_duplicate := true;
    v_existing_lead := v_phone_match;
    v_matched_on := 'phone';
  end if;

  if v_is_duplicate then
    -- Lock only the single target lead row before updating so concurrent
    -- updates (e.g. status changes) serialize cleanly without AB-BA deadlocks.
    perform 1
      from public.leads
     where id = v_existing_lead.id
     for update;

    -- Preserve original email and phone on public.leads; all submitted contact
    -- values are recorded verbatim on public.enquiry_messages.
    update public.leads
       set full_name = v_name,
           company_name = v_company,
           budget_tier = p_budget_tier,
           message = v_message,
           submission_count = submission_count + 1,
           last_submitted_at = v_now,
           source_ip_hash = coalesce(p_source_ip_hash, source_ip_hash)
     where id = v_existing_lead.id
     returning * into v_lead;
  else
    insert into public.leads (
      full_name,
      email,
      phone,
      company_name,
      budget_tier,
      message,
      status,
      submission_count,
      qualification_count,
      source_ip_hash,
      first_submitted_at,
      last_submitted_at,
      created_at,
      updated_at
    )
    values (
      v_name,
      v_email,
      v_phone,
      v_company,
      p_budget_tier,
      v_message,
      'new',
      1,
      0,
      p_source_ip_hash,
      v_now,
      v_now,
      v_now,
      v_now
    )
    returning * into v_lead;

    insert into public.lead_status_history (
      lead_id,
      from_status,
      to_status,
      changed_by,
      note,
      changed_at
    )
    values (
      v_lead.id,
      null,
      'new',
      'system',
      'Lead created from public enquiry form',
      v_now
    );
  end if;

  insert into public.enquiry_messages (
    lead_id,
    message,
    submitted_name,
    submitted_email,
    submitted_phone,
    submitted_company,
    submitted_budget_tier,
    source_ip_hash,
    is_duplicate,
    matched_on,
    conflict_lead_id,
    created_at
  )
  values (
    v_lead.id,
    v_message,
    v_name,
    v_email,
    v_phone,
    v_company,
    p_budget_tier,
    p_source_ip_hash,
    v_is_duplicate,
    v_matched_on,
    v_conflict_lead_id,
    v_now
  )
  returning id into v_message_id;

  return jsonb_build_object(
    'lead_id', v_lead.id,
    'message_id', v_message_id,
    'is_duplicate', v_is_duplicate,
    'matched_on', v_matched_on,
    'conflict_lead_id', v_conflict_lead_id,
    'submission_count', v_lead.submission_count,
    'status', v_lead.status,
    'last_submitted_at', v_lead.last_submitted_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 2: check_rate_limit
-- Sliding-window limiter serialized per bucket_key so concurrent bursts cannot
-- exceed p_max_hits within p_window_seconds.
-- ---------------------------------------------------------------------------
create or replace function public.check_rate_limit(
  p_bucket_key text,
  p_max_hits integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_current_count integer;
  v_oldest_hit timestamptz;
  v_retry_after integer := 0;
begin
  if p_bucket_key is null or char_length(btrim(p_bucket_key)) < 3
     or p_max_hits is null or p_max_hits < 1
     or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'Invalid rate limit parameters' using errcode = '22023';
  end if;

  v_window_start := v_now - make_interval(secs => p_window_seconds);

  perform pg_advisory_xact_lock(hashtextextended('rate_limit:' || p_bucket_key, 0));

  -- Clean expired hits for this bucket to keep the table bounded.
  delete from public.rate_limit_hits
  where bucket_key = p_bucket_key
    and created_at < v_window_start;

  select count(*)::integer, min(created_at)
    into v_current_count, v_oldest_hit
  from public.rate_limit_hits
  where bucket_key = p_bucket_key
    and created_at >= v_window_start;

  if v_current_count >= p_max_hits then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from ((v_oldest_hit + make_interval(secs => p_window_seconds)) - v_now)))::integer
    );

    return jsonb_build_object(
      'allowed', false,
      'current_count', v_current_count,
      'remaining', 0,
      'retry_after_seconds', v_retry_after
    );
  end if;

  insert into public.rate_limit_hits (bucket_key, created_at)
  values (p_bucket_key, v_now);

  return jsonb_build_object(
    'allowed', true,
    'current_count', v_current_count + 1,
    'remaining', greatest(0, p_max_hits - (v_current_count + 1)),
    'retry_after_seconds', 0
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 3: update_lead_status_atomic
-- Updates status under FOR UPDATE lock, appends lead_status_history, and
-- creates a webhook_events outbox row in the SAME transaction every time the
-- lead transitions INTO 'qualified' (including re-qualification).
-- ---------------------------------------------------------------------------
create or replace function public.update_lead_status_atomic(
  p_lead_id uuid,
  p_new_status text,
  p_changed_by text default 'admin',
  p_note text default null,
  p_max_attempts integer default 5
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_lead public.leads%rowtype;
  v_from_status text;
  v_history_id uuid;
  v_webhook_event_id uuid;
  v_idempotency_key text;
  v_new_qual_count integer;
  v_payload jsonb;
begin
  if p_lead_id is null then
    raise exception 'Lead ID cannot be NULL' using errcode = '22023';
  end if;

  if p_new_status is null or p_new_status not in ('new', 'contacted', 'qualified', 'lost') then
    raise exception 'Invalid lead status: %', p_new_status using errcode = '22023';
  end if;

  select *
    into v_lead
  from public.leads
  where id = p_lead_id
  for update;

  if not found then
    return jsonb_build_object('found', false, 'changed', false);
  end if;

  v_from_status := v_lead.status;

  if v_from_status = p_new_status then
    return jsonb_build_object(
      'found', true,
      'changed', false,
      'lead_id', v_lead.id,
      'from_status', v_from_status,
      'to_status', v_lead.status,
      'webhook_event_id', null
    );
  end if;

  v_new_qual_count := v_lead.qualification_count;
  if p_new_status = 'qualified' then
    v_new_qual_count := v_lead.qualification_count + 1;
  end if;

  update public.leads
     set status = p_new_status,
         qualification_count = v_new_qual_count
   where id = v_lead.id
   returning * into v_lead;

  insert into public.lead_status_history (
    lead_id,
    from_status,
    to_status,
    changed_by,
    note,
    changed_at
  )
  values (
    v_lead.id,
    v_from_status,
    p_new_status,
    coalesce(nullif(btrim(p_changed_by), ''), 'admin'),
    nullif(btrim(coalesce(p_note, '')), ''),
    v_now
  )
  returning id into v_history_id;

  if p_new_status = 'qualified' then
    v_idempotency_key := format('lead:%s:qualified:%s', v_lead.id, v_new_qual_count);

    v_payload := jsonb_build_object(
      'event', 'lead.qualified',
      'idempotency_key', v_idempotency_key,
      'occurred_at', v_now,
      'qualification_number', v_new_qual_count,
      'previous_status', v_from_status,
      'lead', jsonb_build_object(
        'id', v_lead.id,
        'full_name', v_lead.full_name,
        'email', v_lead.email,
        'phone', v_lead.phone,
        'company_name', v_lead.company_name,
        'budget_tier', v_lead.budget_tier,
        'status', v_lead.status,
        'submission_count', v_lead.submission_count,
        'first_submitted_at', v_lead.first_submitted_at,
        'last_submitted_at', v_lead.last_submitted_at
      )
    );

    insert into public.webhook_events (
      lead_id,
      event_type,
      idempotency_key,
      payload,
      status,
      attempt_count,
      max_attempts,
      next_attempt_at,
      created_at,
      updated_at
    )
    values (
      v_lead.id,
      'lead.qualified',
      v_idempotency_key,
      v_payload,
      'pending',
      0,
      greatest(1, least(20, coalesce(p_max_attempts, 5))),
      v_now,
      v_now,
      v_now
    )
    returning id into v_webhook_event_id;
  end if;

  return jsonb_build_object(
    'found', true,
    'changed', true,
    'lead_id', v_lead.id,
    'history_id', v_history_id,
    'from_status', v_from_status,
    'to_status', v_lead.status,
    'qualification_count', v_lead.qualification_count,
    'webhook_event_id', v_webhook_event_id,
    'idempotency_key', v_idempotency_key,
    'changed_at', v_now
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 4: claim_due_webhook_events
-- Leases due outbox events using FOR UPDATE SKIP LOCKED so concurrent workers
-- never double-deliver the same event, and recovers stale 'processing' locks.
-- ---------------------------------------------------------------------------
create or replace function public.claim_due_webhook_events(
  p_batch_size integer default 10,
  p_stale_lock_seconds integer default 300,
  p_event_id uuid default null
)
returns setof public.webhook_events
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_batch_size integer := greatest(1, least(100, coalesce(p_batch_size, 10)));
  v_stale_lock_seconds integer := greatest(30, coalesce(p_stale_lock_seconds, 300));
  v_stale_before timestamptz := v_now - make_interval(secs => v_stale_lock_seconds);
begin
  -- First retire any stale processing events that already exhausted attempts.
  update public.webhook_events
     set status = 'dead_letter',
         locked_at = null,
         last_error = coalesce(last_error, 'Worker lock expired after max attempts')
   where (p_event_id is null or id = p_event_id)
     and status = 'processing'
     and locked_at <= v_stale_before
     and attempt_count >= max_attempts;

  return query
  with candidate as (
    select id
    from public.webhook_events
    where (p_event_id is null or id = p_event_id)
      and attempt_count < max_attempts
      and (
        (status in ('pending', 'failed') and next_attempt_at <= v_now)
        or (status = 'processing' and locked_at <= v_stale_before)
      )
    order by next_attempt_at asc, created_at asc
    limit v_batch_size
    for update skip locked
  )
  update public.webhook_events we
     set status = 'processing',
         locked_at = v_now,
         attempt_count = we.attempt_count + 1
    from candidate c
   where we.id = c.id
  returning we.*;
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 5: record_webhook_attempt
-- Records delivery attempt telemetry and updates event status atomically with
-- exponential backoff on retryable failures or dead_letter once exhausted.
-- ---------------------------------------------------------------------------
create or replace function public.record_webhook_attempt(
  p_event_id uuid,
  p_attempt_number integer,
  p_request_url text,
  p_succeeded boolean,
  p_http_status integer default null,
  p_response_body text default null,
  p_error_message text default null,
  p_duration_ms integer default null,
  p_retry_delay_seconds integer default null,
  p_force_dead_letter boolean default false
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_event public.webhook_events%rowtype;
  v_next_status text;
  v_next_attempt_at timestamptz;
  v_delay_seconds integer;
  v_exp integer;
  v_force_dead_letter boolean := coalesce(p_force_dead_letter, false);
  v_response text := left(p_response_body, 2000);
  v_error text := left(p_error_message, 2000);
begin
  if p_event_id is null or p_attempt_number is null or p_attempt_number < 1
     or p_request_url is null or char_length(btrim(p_request_url)) = 0
     or p_succeeded is null then
    raise exception 'Invalid webhook attempt parameters' using errcode = '22023';
  end if;

  select *
    into v_event
  from public.webhook_events
  where id = p_event_id
  for update;

  if not found then
    return jsonb_build_object('found', false, 'applied', false);
  end if;

  -- Record attempt telemetry idempotently even if the worker is late.
  insert into public.webhook_attempts (
    event_id,
    attempt_number,
    request_url,
    http_status,
    response_body,
    error_message,
    duration_ms,
    succeeded,
    attempted_at
  )
  values (
    p_event_id,
    p_attempt_number,
    left(p_request_url, 1000),
    p_http_status,
    v_response,
    v_error,
    p_duration_ms,
    p_succeeded,
    v_now
  )
  on conflict (event_id, attempt_number) do nothing;

  -- Terminal-state protection: never mutate delivered or dead_letter events.
  if v_event.status in ('delivered', 'dead_letter') then
    return jsonb_build_object(
      'found', true,
      'applied', false,
      'reason', 'terminal_state',
      'event_id', p_event_id,
      'status', v_event.status
    );
  end if;

  -- Attempt-number fencing: a late worker from an earlier attempt must never
  -- overwrite the state owned by a newer active attempt.
  if v_event.status <> 'processing' or v_event.attempt_count <> p_attempt_number then
    return jsonb_build_object(
      'found', true,
      'applied', false,
      'reason', 'stale_attempt',
      'event_id', p_event_id,
      'status', v_event.status,
      'current_attempt_count', v_event.attempt_count
    );
  end if;

  if p_succeeded then
    v_next_status := 'delivered';
    v_next_attempt_at := v_now;

    update public.webhook_events
       set status = v_next_status,
           delivered_at = v_now,
           locked_at = null,
           last_error = null
     where id = p_event_id;
  elsif v_force_dead_letter or p_attempt_number >= v_event.max_attempts then
    v_next_status := 'dead_letter';
    v_next_attempt_at := v_now;

    update public.webhook_events
       set status = v_next_status,
           locked_at = null,
           last_error = coalesce(v_error, format('HTTP %s', coalesce(p_http_status::text, 'error')))
     where id = p_event_id;
  else
    -- Exponential backoff: 30s, 60s, 120s, 240s, ... capped at 1 hour.
    -- Explicit NULL check because PostgreSQL GREATEST(5, NULL) returns 5.
    -- Exponent clamped to [0, 10] to guarantee no integer overflow.
    if p_retry_delay_seconds is not null then
      v_delay_seconds := greatest(5, least(3600, p_retry_delay_seconds));
    else
      v_exp := least(10, greatest(0, p_attempt_number - 1));
      v_delay_seconds := least(3600, (30 * power(2, v_exp))::integer);
    end if;
    v_next_status := 'failed';
    v_next_attempt_at := v_now + make_interval(secs => v_delay_seconds);

    update public.webhook_events
       set status = v_next_status,
           locked_at = null,
           next_attempt_at = v_next_attempt_at,
           last_error = coalesce(v_error, format('HTTP %s', coalesce(p_http_status::text, 'error')))
     where id = p_event_id;
  end if;

  return jsonb_build_object(
    'found', true,
    'applied', true,
    'event_id', p_event_id,
    'status', v_next_status,
    'next_attempt_at', v_next_attempt_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 6: get_lead_stats
-- Returns live aggregate counts for the admin dashboard KPI cards.
-- ---------------------------------------------------------------------------
create or replace function public.get_lead_stats()
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'total', count(*)::integer,
    'new', count(*) filter (where status = 'new')::integer,
    'contacted', count(*) filter (where status = 'contacted')::integer,
    'qualified', count(*) filter (where status = 'qualified')::integer,
    'lost', count(*) filter (where status = 'lost')::integer
  )
  from public.leads;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 7: get_daily_summary
-- Computes lead creation counts (by status & budget) and status transitions
-- for a single Asia/Kolkata calendar day (defaults to yesterday IST).
-- ---------------------------------------------------------------------------
create or replace function public.get_daily_summary(
  p_target_date date default null
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_date date := coalesce(p_target_date, ((now() at time zone 'Asia/Kolkata')::date - 1));
  v_start timestamptz := (v_date::timestamp at time zone 'Asia/Kolkata');
  v_end timestamptz := ((v_date + 1)::timestamp at time zone 'Asia/Kolkata');
  v_total_created integer;
  v_by_status jsonb;
  v_by_budget jsonb;
  v_total_transitions integer;
  v_transitions_by_to jsonb;
  v_transitions_by_pair jsonb;
begin
  select count(*)::integer
    into v_total_created
  from public.leads
  where created_at >= v_start
    and created_at < v_end;

  select jsonb_build_object(
    'new', count(*) filter (where status = 'new')::integer,
    'contacted', count(*) filter (where status = 'contacted')::integer,
    'qualified', count(*) filter (where status = 'qualified')::integer,
    'lost', count(*) filter (where status = 'lost')::integer
  )
    into v_by_status
  from public.leads
  where created_at >= v_start
    and created_at < v_end;

  select jsonb_build_object(
    'under_50k', count(*) filter (where budget_tier = 'under_50k')::integer,
    '50k_to_2l', count(*) filter (where budget_tier = '50k_to_2l')::integer,
    '2l_to_5l', count(*) filter (where budget_tier = '2l_to_5l')::integer,
    '5l_to_10l', count(*) filter (where budget_tier = '5l_to_10l')::integer,
    'above_10l', count(*) filter (where budget_tier = 'above_10l')::integer
  )
    into v_by_budget
  from public.leads
  where created_at >= v_start
    and created_at < v_end;

  select count(*)::integer
    into v_total_transitions
  from public.lead_status_history
  where changed_at >= v_start
    and changed_at < v_end
    and from_status is not null;

  select jsonb_build_object(
    'new', count(*) filter (where to_status = 'new')::integer,
    'contacted', count(*) filter (where to_status = 'contacted')::integer,
    'qualified', count(*) filter (where to_status = 'qualified')::integer,
    'lost', count(*) filter (where to_status = 'lost')::integer
  )
    into v_transitions_by_to
  from public.lead_status_history
  where changed_at >= v_start
    and changed_at < v_end
    and from_status is not null;

  select coalesce(jsonb_object_agg(pair_key, pair_count), '{}'::jsonb)
    into v_transitions_by_pair
  from (
    select format('%s->%s', from_status, to_status) as pair_key,
           count(*)::integer as pair_count
    from public.lead_status_history
    where changed_at >= v_start
      and changed_at < v_end
      and from_status is not null
    group by from_status, to_status
  ) t;

  return jsonb_build_object(
    'date', to_char(v_date, 'YYYY-MM-DD'),
    'timezone', 'Asia/Kolkata',
    'window_start', v_start,
    'window_end', v_end,
    'total_leads_created', v_total_created,
    'leads_by_status', v_by_status,
    'leads_by_budget', v_by_budget,
    'status_transitions', jsonb_build_object(
      'total', v_total_transitions,
      'by_to_status', v_transitions_by_to,
      'by_pair', v_transitions_by_pair
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 8: cleanup_expired_security_records
-- Safely prunes old expired/revoked admin_sessions and stale rate_limit_hits.
-- NEVER deletes active sessions or audit tables (leads, enquiry_messages,
-- lead_status_history, webhook_events, webhook_attempts).
-- ---------------------------------------------------------------------------
create or replace function public.cleanup_expired_security_records(
  p_session_retention_days integer default 30,
  p_rate_limit_retention_hours integer default 24
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_session_days integer := greatest(1, least(365, coalesce(p_session_retention_days, 30)));
  v_rate_hours integer := greatest(2, least(720, coalesce(p_rate_limit_retention_hours, 24)));
  v_session_cutoff timestamptz := v_now - make_interval(days => v_session_days);
  v_rate_cutoff timestamptz := v_now - make_interval(hours => v_rate_hours);
  v_deleted_sessions integer := 0;
  v_deleted_rate_hits integer := 0;
begin
  delete from public.admin_sessions
  where (revoked_at is not null and revoked_at < v_session_cutoff)
     or (expires_at < v_session_cutoff);
  get diagnostics v_deleted_sessions = row_count;

  delete from public.rate_limit_hits
  where created_at < v_rate_cutoff;
  get diagnostics v_deleted_rate_hits = row_count;

  return jsonb_build_object(
    'deleted_sessions', v_deleted_sessions,
    'deleted_rate_limit_hits', v_deleted_rate_hits,
    'session_cutoff', v_session_cutoff,
    'rate_limit_cutoff', v_rate_cutoff,
    'cleaned_at', v_now
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security (Deny-by-Default) & Least-Privilege Grants
-- ---------------------------------------------------------------------------
alter table public.leads enable row level security;
alter table public.enquiry_messages enable row level security;
alter table public.lead_status_history enable row level security;
alter table public.webhook_events enable row level security;
alter table public.webhook_attempts enable row level security;
alter table public.rate_limit_hits enable row level security;
alter table public.admin_sessions enable row level security;

-- Revoke direct access from public/browser-facing Supabase roles.
revoke all on table public.leads from public;
revoke all on table public.enquiry_messages from public;
revoke all on table public.lead_status_history from public;
revoke all on table public.webhook_events from public;
revoke all on table public.webhook_attempts from public;
revoke all on table public.rate_limit_hits from public;
revoke all on table public.admin_sessions from public;

-- Revoke function execution from public.
revoke all on function public.set_updated_at() from public;
revoke all on function public.submit_lead_atomic(text, text, text, text, text, text, text, integer) from public;
revoke all on function public.check_rate_limit(text, integer, integer) from public;
revoke all on function public.update_lead_status_atomic(uuid, text, text, text, integer) from public;
revoke all on function public.claim_due_webhook_events(integer, integer, uuid) from public;
revoke all on function public.record_webhook_attempt(uuid, integer, text, boolean, integer, text, text, integer, integer, boolean) from public;
revoke all on function public.get_lead_stats() from public;
revoke all on function public.get_daily_summary(date) from public;
revoke all on function public.cleanup_expired_security_records(integer, integer) from public;

-- Explicitly revoke from Supabase client roles (guarded for plain PostgreSQL compatibility).
do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format(
        'revoke all on table public.leads, public.enquiry_messages, public.lead_status_history, public.webhook_events, public.webhook_attempts, public.rate_limit_hits, public.admin_sessions from %I',
        v_role
      );
      execute format(
        'revoke all on function public.set_updated_at(), public.submit_lead_atomic(text, text, text, text, text, text, text, integer), public.check_rate_limit(text, integer, integer), public.update_lead_status_atomic(uuid, text, text, text, integer), public.claim_due_webhook_events(integer, integer, uuid), public.record_webhook_attempt(uuid, integer, text, boolean, integer, text, text, integer, integer, boolean), public.get_lead_stats(), public.get_daily_summary(date), public.cleanup_expired_security_records(integer, integer) from %I',
        v_role
      );
    end if;
  end loop;
end;
$$;

-- Grant explicit least-privilege access only to service_role (server-side).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table
      public.leads,
      public.enquiry_messages,
      public.lead_status_history,
      public.webhook_events,
      public.webhook_attempts,
      public.rate_limit_hits,
      public.admin_sessions
    to service_role;

    grant execute on function public.submit_lead_atomic(text, text, text, text, text, text, text, integer) to service_role;
    grant execute on function public.check_rate_limit(text, integer, integer) to service_role;
    grant execute on function public.update_lead_status_atomic(uuid, text, text, text, integer) to service_role;
    grant execute on function public.claim_due_webhook_events(integer, integer, uuid) to service_role;
    grant execute on function public.record_webhook_attempt(uuid, integer, text, boolean, integer, text, text, integer, integer, boolean) to service_role;
    grant execute on function public.get_lead_stats() to service_role;
    grant execute on function public.get_daily_summary(date) to service_role;
    grant execute on function public.cleanup_expired_security_records(integer, integer) to service_role;
  end if;
end;
$$;

commit;
