# LeadDesk

**LeadDesk** is a production-oriented business lead management and enquiry automation platform built with Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, and Supabase PostgreSQL.

It pairs a clean public enquiry website with an authenticated admin CRM dashboard, atomic 24-hour deduplication and conflict detection, transactional `lead.qualified` webhook outbox delivery with retries and SSRF defense, and a secret-protected `Asia/Kolkata` daily summary reporting API.

---

## 1. Features

### Public Website & Enquiry Intake
- Responsive marketing landing page and accessible enquiry form (`/`).
- Fields: Full Name, Email, Indian mobile number (10 digits starting with `6–9`), Company Name, Budget tier (`under_50k`, `50k_to_2l`, `2l_to_5l`, `5l_to_10l`, `above_10l`), and Message.
- Independent client-side and server-side Zod v4 validation.
- 16 KB streaming request body cap, hidden honeypot spam field (`website`), and DB-backed sliding-window rate limiting (5 enquiries / IP / hour).
- Atomic 24-hour duplicate detection by case-insensitive email **or** normalized phone:
  - Preserves original `email` and `phone` on `leads` and increments `submission_count`.
  - Appends every submission verbatim to `enquiry_messages`.
  - Flags cross-lead conflicts (email matches Lead A, phone matches Lead B) for admin review without auto-merging.

### Admin Authentication & CRM Dashboard (`/admin`)
- Single-admin password login (`/admin/login`) backed by Node.js native `crypto.scrypt` (colon-delimited hash format to prevent `$` expansion in `.env` loaders).
- Opaque 32-byte session tokens stored only as SHA-256 hashes in `admin_sessions`.
- Secure cookie policy: `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` in production, configurable TTL (`1–168` hours, default `24`).
- Dual CSRF protection on mutations (`Origin`/`Referer` verification + constant-time `x-csrf-token`).
- Login rate limiting (5 attempts / 15 minutes / IP) and server-side revocation on logout.
- Live KPI cards (`Total`, `New`, `Contacted`, `Qualified`, `Lost`), newest-first server-paginated table, combined search (name, email, phone), budget filter, status filter, and clear filters.
- Slide-over lead details drawer showing full lead record, enquiry message history, conflict flags, immutable status history timeline, and read-only webhook outbox status.
- Atomic status transitions (`new`, `contacted`, `qualified`, `lost`) recording `lead_status_history` and enqueuing a new `lead.qualified` outbox event on every transition into `qualified` (including re-qualification).
- Filtered CSV export (up to 50,000 rows, accurate `X-Export-Truncated` detection) using PapaParse with RFC 4180 escaping, UTF-8 BOM (for `₹` in Excel), and formula-injection neutralization.

### Automated Operations
- Transactional webhook outbox (`webhook_events` + `webhook_attempts`) with attempt-number fencing, terminal-state protection, exponential backoff (30s → 1h, max 5 attempts), `Idempotency-Key`, and HMAC-SHA256 signing (`X-LeadDesk-Signature`).
- Best-effort post-response delivery via Next.js `after()` plus secret-protected batch worker endpoint (`POST /api/cron/webhooks`).
- Strict SSRF protection: blocks private/loopback/link-local/CGNAT/metadata/NAT64/multicast/reserved IPv4 & IPv6 (including bracketed & hex IPv4-mapped forms), validates all DNS A/AAAA records, and pins the validated IP at socket connection time while preserving `Host`, SNI, and TLS certificate verification.
- Protected daily summary endpoint (`GET` and `POST /api/cron/daily`) reporting yesterday's leads and status transitions in `Asia/Kolkata`.
- Non-developer operations runbook in [OPERATIONS.md](./OPERATIONS.md).

---

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Framework | Next.js `16.5.3` (App Router, `cacheComponents: true`) |
| UI | React `19.3.1`, TypeScript `^5`, Tailwind CSS `4.3.3`, Lucide React |
| Database | Supabase PostgreSQL 17 (server-side access via `@supabase/supabase-js`) |
| Validation | Zod `^4.6.7` (shared client + server schemas) |
| CSV Export | PapaParse `^5.7.2` with custom formula-injection sanitizer |
| Crypto / Security | Node.js native `node:crypto` (`scrypt`, `timingSafeEqual`, HMAC-SHA256, SHA-256), `node:net`, `node:dns/promises`, `node:https` |
| Testing | Vitest `^5.1.2` |

> Note: `bcryptjs` and `jose` remain listed in `package.json` from the initial scaffold and are currently unused; they were intentionally retained pending explicit removal approval.

---

## 3. Architecture Overview

```text
Browser (Public Form / Admin CRM)
  │  No NEXT_PUBLIC_ Supabase keys; zero direct DB access
  ▼
Next.js 16 App Router (Server Components + Route Handlers)
  ├── POST /api/leads                    → rate limit + honeypot + Zod + submit_lead_atomic
  ├── POST /api/auth/login|logout        → Origin/CSRF + scrypt + opaque SHA-256 sessions
  ├── GET  /api/auth/me                  → active session inspection + CSRF token
  ├── GET  /api/admin/leads              → server-paginated leads + get_lead_stats
  ├── GET  /api/admin/leads/export       → batched filtered CSV export (≤50,000 rows)
  ├── GET  /api/admin/leads/[id]         → lead detail + messages + status history + events
  ├── PATCH /api/admin/leads/[id]/status → update_lead_status_atomic + after() webhook dispatch
  ├── POST /api/cron/webhooks            → CRON_SECRET + DNS-pinned worker + retries
  └── GET|POST /api/cron/daily           → CRON_SECRET + get_daily_summary (Asia/Kolkata)
  ▼
Supabase PostgreSQL (service_role only; RLS enabled, 0 public policies)
  ├── Tables: leads, enquiry_messages, lead_status_history,
  │           webhook_events, webhook_attempts, rate_limit_hits, admin_sessions
  └── RPCs:   submit_lead_atomic, check_rate_limit, update_lead_status_atomic,
              claim_due_webhook_events, record_webhook_attempt,
              get_lead_stats, get_daily_summary, cleanup_expired_security_records
```

---

## 4. Local Setup

### Prerequisites
- Node.js 20+ (LTS recommended) and `npm`
- A Supabase PostgreSQL project (with service-role/secret key)

### Installation
```bash
git clone https://github.com/OmkarAndhale1/leaddesk.git
cd leaddesk
npm install
cp .env.example .env.local
```

Fill in `.env.local` using the environment variable names below (never commit `.env.local`).

### Start the App
```bash
npm run dev
```

- Public website & enquiry form: `http://localhost:3000`
- Admin sign-in: `http://localhost:3000/admin/login`
- Admin CRM dashboard: `http://localhost:3000/admin`

---

## 5. Environment Variables (Names Only)

Never commit real values or print `.env.local`. See [.env.example](./.env.example) for descriptions:

| Variable | Required | Purpose |
|---|---|---|
| `SUPABASE_URL` | Yes | Server-side Supabase project URL (`https://` required in production) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-side privileged Supabase key (never prefixed with `NEXT_PUBLIC_`) |
| `ADMIN_PASSWORD_HASH` | Yes | Colon-delimited `scrypt` password hash |
| `IP_HASH_SECRET` | Yes | Secret key for HMAC-SHA256 hashing of normalized client IPs |
| `CRON_SECRET` | For cron | Secret protecting `/api/cron/daily` and `/api/cron/webhooks` (≥16 chars in production) |
| `QUALIFIED_WEBHOOK_URL` | For webhooks | Public HTTPS destination URL for `lead.qualified` POST events |
| `QUALIFIED_WEBHOOK_SECRET` | Optional | Shared HMAC-SHA256 signing secret for outbound webhooks |
| `APP_URL` | Optional | Canonical public app URL for strict `Origin` checks |
| `ADMIN_SESSION_TTL_HOURS` | Optional | Session lifetime in hours (`1–168`, default `24`) |

---

## 6. Database Setup

Apply [supabase/migrations/0001_initial_schema.sql](./supabase/migrations/0001_initial_schema.sql) to your Supabase PostgreSQL database via the Supabase SQL Editor or Supabase CLI (`supabase db push`).

The migration creates:
- 7 tables with strict primary keys, foreign keys, unique constraints, and CHECK constraints.
- 27 indexes (including partial indexes for due webhooks, stale locks, and active sessions).
- 2 `updated_at` triggers.
- 9 `SECURITY INVOKER` functions with `search_path = public, pg_temp`.
- Deny-by-default RLS on all 7 tables (0 policies) with `public`, `anon`, and `authenticated` privileges revoked and explicit least-privilege grants assigned only to `service_role`.

> Note: On a new Supabase project, a pre-existing platform helper `public.rls_auto_enable()` (`returns event_trigger`) may appear as a Supabase Advisor lint warning (`0028`/`0029`); it is not created by LeadDesk and cannot be executed over PostgREST `/rest/v1/rpc`.

---

## 7. Admin Password Hash Setup

Generate a fresh colon-delimited `scrypt` hash locally without saving plaintext passwords to disk:

```bash
npm run hash:password
```

Copy the printed `scrypt:<N>:<r>:<p>:<saltHex>:<keyHex>` value into `ADMIN_PASSWORD_HASH` inside `.env.local` (or Vercel Environment Variables). Colon delimiters are used intentionally so Next.js `@next/env` (`dotenv-expand`) and shells do not corrupt `$` segments.

For the internship assessment submission, communicate the test admin password **separately by email** — never commit it to GitHub.

---

## 8. API Endpoint Overview

| Method & Path | Auth | Description |
|---|---|---|
| `POST /api/leads` | Public (rate-limited + honeypot) | Validate and submit an enquiry atomically with 24h dedup |
| `POST /api/auth/login` | Public (Origin + rate-limited) | Verify admin password and issue HTTP-only session cookie |
| `POST /api/auth/logout` | Session + Origin + CSRF (when active) | Revoke server-side session and clear cookie |
| `GET /api/auth/me` | Session cookie | Verify session and return per-session CSRF token |
| `GET /api/admin/leads` | Session cookie | Paginated leads with search/budget/status filters + KPI counts |
| `GET /api/admin/leads/export` | Session cookie | CSV export of all matching filtered rows (up to 50,000) |
| `GET /api/admin/leads/[id]` | Session cookie | Lead details, message history, status audit, webhook events |
| `PATCH /api/admin/leads/[id]/status` | Session + Origin + CSRF | Atomic status update + transactional `lead.qualified` outbox |
| `POST /api/cron/webhooks` | `x-cron-secret` or `Bearer` | Claim and deliver due webhook outbox events (max 5/batch) |
| `GET` / `POST /api/cron/daily` | `x-cron-secret` or `Bearer` | Yesterday's `Asia/Kolkata` lead & transition summary |

All sensitive API responses include `Cache-Control: no-store`.

---

## 9. Testing & Quality Checks

```bash
npm test          # Vitest unit & regression suite
npm run typecheck # TypeScript strict check (tsc --noEmit)
npm run lint      # ESLint (Next.js + React 19 rules)
npm run build     # Production Next.js build
git diff --check  # Whitespace check
```

Latest verification results:
- `npm test`: **5/5 test files, 60/60 tests passed** (`3.27s`)
- `npm run typecheck`: **passed** (exit `0`)
- `npm run lint`: **passed** (exit `0`)
- `npm run build`: **passed** (exit `0`, 14 routes compiled)
- `git diff --check`: **passed** (exit `0`)
- `npm audit --audit-level=high`: **passed** (`0 vulnerabilities`)

Database and production verification results:
- **Live deployment:** Production is live at **`https://leaddesk-jet.vercel.app`** (commit `a252b79`, Vercel Cron configured in [vercel.json](./vercel.json)).
- **Database integration tests:** Phase 1 (13 live PostgreSQL 17 suites) and Phase 2 controlled live `POST /api/leads` tests (valid `201`, duplicate `200`, invalid `400`, cleanup approved) passed.
- **Webhook delivery & retry worker:** Verified live — `POST /api/cron/webhooks` runs every **5 minutes** (`HTTP 200`, `0` errors), and a `lead.qualified` event was delivered on attempt 1 (`HTTP 200`, `355 ms`).
- **Daily cron endpoint:** Authentication and previous-day `Asia/Kolkata` summary verified live (`GET /api/cron/daily` returned `401` unauthenticated and `200` authorized). Vercel Cron is scheduled at `30 3 * * *` UTC (`09:00 AM IST` window); the **first automatic scheduled execution has not occurred yet**.

---

## 10. Security Measures

- **Transport & headers (`next.config.ts`):** `poweredByHeader: false`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, production `HSTS`, and a Next.js-compatible `Content-Security-Policy` (`frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`).
- **Database isolation:** Deny-by-default RLS on all 7 tables, `anon`/`authenticated` revoked, explicit `service_role` grants, `search_path = public, pg_temp` on all functions, parameterized Supabase SDK calls, and PostgREST search-term sanitization.
- **Session & CSRF security:** Colon-delimited `scrypt` (`MAX_N=65536`, `maxmem=128 MB`), `timingSafeEqual`, SHA-256 hashed opaque tokens, `HttpOnly`, `SameSite=Strict`, `Secure` in production, `Path=/`, exact `localhost`/`127.0.0.1` Origin exceptions only, and constant-time `x-csrf-token` validation.
- **SSRF & webhook defense:** Blocks private/loopback/link-local/CGNAT/metadata/NAT64/multicast/reserved IPv4 & IPv6 literals (including bracketed & hex IPv4-mapped forms), validates all DNS A/AAAA records, pins socket connection IP (`node:https`/`node:http`) preserving `Host`/SNI/TLS checks, disables redirects, caps response reading at 4 KB, redacts URL query strings/fragments, and signs payloads with HMAC-SHA256.
- **Export & abuse controls:** CSV formula-injection neutralization (including leading whitespace/tab/CR), honeypot trap, sliding-window DB rate limiting, trusted Vercel proxy IP extraction with IPv6 `/64` normalization, and HMAC-SHA256 IP hashing.

---

## 11. Known Limitations

- **CSP inline scripts:** `Content-Security-Policy` includes `'unsafe-inline'` for `script-src` and `style-src` to stay compatible with Next.js App Router hydration without adding per-request nonce middleware.
- **SameSite=Strict cross-site navigation:** Following a link to `/admin` directly from an external site will not send the session cookie on the initial cross-site GET, redirecting once to `/admin/login`. Navigating directly or refreshing works normally.
- **Deferred webhook attempt count:** When the `25s` worker batch deadline is reached after claiming events, deferred events call `record_webhook_attempt(..., retryDelaySeconds: 5)` without making an HTTP call, which still consumes one of the 5 attempts. A dedicated `release_webhook_event` RPC would avoid this (not added to preserve frozen schema).
- **Webhook retry details:** Only numeric `Retry-After` headers are parsed (HTTP-date falls back to DB exponential backoff). One DNS-resolved IP is pinned per batch rather than failing over across multiple A/AAAA records.
- **Unscheduled cleanup & first automatic daily run:** `cleanup_expired_security_records()` is ready in PostgreSQL but not scheduled. While webhook delivery (`HTTP 200`), the 5-minute webhook retry worker (`HTTP 200`), and `GET /api/cron/daily` auth/summary (`401`/`200`) are verified live, the **first automatic scheduled execution** of Vercel Cron (`30 3 * * *` UTC) has not fired yet.

---

## 12. Performance & Scalability

### At 50,000 leads per day and 20 staff members, what breaks first and what would you change?

*Analytical assessment (no synthetic 50k/day load benchmarks have been executed):*

At 50,000 leads/day (~1.5M rows/month; ~0.58 avg/s, bursts ~5–20/s) and 20 concurrent staff, **admin search breaks first**: `applyLeadFilters` runs leading-wildcard `ilike '%term%'` across `full_name`, `email`, and `phone`, forcing sequential scans because standard B-tree indexes cannot accelerate leading wildcards. Second, `count: "exact"`, offset pagination, and `get_lead_stats()` slow as `leads` grows. Third, CSV export buffers up to 50,000 rows in serverless memory before responding. Fourth, the webhook cron batch (default 5/run) cannot keep up if thousands qualify daily, and `rate_limit_hits` accumulates write churn. (Because `@supabase/supabase-js` uses PostgREST HTTP pooling, direct TCP connection exhaustion is less immediate.)

**Changes to implement:**
1. Add `pg_trgm` GIN indexes for fast substring search (or full-text `tsvector`).
2. Replace offset pagination and exact counts with keyset pagination `(last_submitted_at, id)` and cached KPI counts.
3. Stream CSV exports directly via `ReadableStream` or background jobs.
4. Move hot IP rate limiting to Redis/edge WAF and schedule `cleanup_expired_security_records()`.
5. Move webhook delivery to a dedicated queue/worker (`pgmq`/QStash/SQS) with higher throughput.
6. Partition or archive `leads`, `enquiry_messages`, and `lead_status_history` monthly.

---

## 13. What I Would Improve With Two Additional Development Days

1. **Streaming CSV & `pg_trgm` search:** Add a reviewed migration for `pg_trgm` GIN indexes and convert `/api/admin/leads/export` to stream batches directly via `ReadableStream`.
2. **Webhook operations UI & safe defer RPC:** Add a dedicated `/admin/webhooks` view to inspect `dead_letter` events and safely re-queue them, plus a `release_webhook_event` RPC that defers deadline-paused events without incrementing `attempt_count`.
3. **Nonce-based CSP & automated cleanup:** Introduce per-request CSP nonces in Next.js middleware to drop `'unsafe-inline'`, remove unused template packages (`bcryptjs`, `jose`), and schedule `cleanup_expired_security_records()`.
4. **End-to-end tests & live verification:** Add Playwright E2E tests covering enquiry submission, duplicate handling, admin login, filtering, status history, CSV download, and a staged live webhook receiver test.
5. **Observability:** Add structured JSON logging, alerting for dead-letter spikes, and a live `npm audit` CI gate via GitHub Actions.

---

## 14. AI Assistance Disclosure

- **Primary AI tool used:** Google Antigravity (Gemini-based agentic coding assistant) inside VS Code.
- **How it was used:** Inspecting the existing Next.js scaffold, authoring the hardened PostgreSQL migration (`0001_initial_schema.sql`), implementing Phase 2–5 application routes/UI/utilities/tests, diagnosing the Windows Vitest 5 and `@next/env` `$`-expansion issues, performing Phase 1, Phase 5, and Phase 6 security/performance audits, implementing hardening patches (A1–A7, S1–S5, S7), and drafting `OPERATIONS.md`, `README.md`, `ASSESSMENT.md`, and `DEPLOYMENT.md`.
- **Human ownership & verification:** The project owner created and linked the GitHub repository and Supabase project, configured `.env.local` secrets locally (never shared in source control), generated the admin password hash, approved schema/hardening decisions and test-data cleanup, manually verified the live login and CRM dashboard in the browser, and remains responsible for reviewing, deploying, and explaining all code during the technical interview.
- **Additional documentation:** See [ASSESSMENT.md](./ASSESSMENT.md) for requirement mapping, [OPERATIONS.md](./OPERATIONS.md) for non-developer operations, and [DEPLOYMENT.md](./DEPLOYMENT.md) for deployment preparation.
