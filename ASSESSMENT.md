# LeadDesk — Assessment Requirement Mapping

This document maps every original **Cybersync Technologies Software Development Internship Assessment** requirement (Parts 1–5 and X1–X3) to its actual implementation, test evidence, and honest verification status.

> **Status legend:**
> - **Complete** — Implemented and directly verified by automated tests and/or live checks.
> - **Partially Verified** — Implemented and unit-tested, but a live external integration or production step has not yet been executed.
> - **Pending** — Not yet executed/deployed or requires external/manual setup.

---

## Part 1: LeadDesk Functionality

| Requirement | Implementation (Files / API / DB) | Test / Verification Evidence | Status |
|---|---|---|---|
| Public landing page & enquiry form (Full Name, Email, Indian phone, Company, Budget dropdown, Message) | [page.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/page.tsx), [site-header.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/components/site-header.tsx), [enquiry-form.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/components/enquiry-form.tsx) | Built cleanly (`npm run build`); manual landing page check and controlled live `POST /api/leads` test during Phase 2 | Complete |
| Client-side & independent server-side validation (email, 10-digit Indian phone `6–9`, budget tiers, message length) | [validation.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/validation.ts), [lead-intake.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/lead-intake.ts), [route.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/api/leads/route.ts), DB CHECK constraints in [0001_initial_schema.sql](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/supabase/migrations/0001_initial_schema.sql) | `tests/unit/phase1-utilities.test.ts`, `tests/unit/phase2-lead-intake.test.ts`, live Phase 2 invalid email/phone HTTP checks (0 DB rows created) | Complete |
| 24-hour atomic duplicate protection (email OR phone, case-insensitive, phone normalized, preserve messages, conflict flagging without auto-merge) | `submit_lead_atomic()` in [0001_initial_schema.sql](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/supabase/migrations/0001_initial_schema.sql), [lead-intake.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/lead-intake.ts) | Live PG 17 test suite (Phase 1), live Phase 2 duplicate email test (200 OK, original contact preserved, 2 messages stored, cleanup approved), `tests/unit/phase2-lead-intake.test.ts` | Complete |
| Honeypot spam trap & max 5 submissions per IP per hour | [client-ip.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/client-ip.ts), [lead-intake.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/lead-intake.ts), `check_rate_limit()` in [0001_initial_schema.sql](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/supabase/migrations/0001_initial_schema.sql) | `tests/unit/phase2-lead-intake.test.ts`, live PG 17 rate-limit test suite (Phase 1) | Complete |
| Admin authentication, secure HTTP-only sessions, CSRF, logout revocation, login rate limiting | [password.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/password.ts), [auth.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/auth.ts), [admin-auth-server.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/admin-auth-server.ts), `/api/auth/{login,logout,me}`, [login/page.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/admin/login/page.tsx) | `tests/unit/phase3-auth.test.ts`, manual browser login verified with active session in `admin_sessions` (Phase 3/4), Phase 6 `SameSite=Strict` & S2/S5 regression tests | Complete |
| Admin CRM dashboard (KPI cards, newest-first table, search, budget & status filters, pagination, lead details, status history timeline) | [admin-dashboard.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/components/admin-dashboard.tsx), [lead-detail-drawer.tsx](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/components/lead-detail-drawer.tsx), [admin-leads.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/admin-leads.ts), `/api/admin/leads/**`, `get_lead_stats()`, `update_lead_status_atomic()` | `tests/unit/phase4-admin-crm.test.ts`, manual Phase 4 browser verification, unauthenticated 401 probes | Complete |
| Filtered CSV export of all matching records with formula-injection protection | [csv.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/csv.ts), [admin-leads.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/admin-leads.ts), [export/route.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/api/admin/leads/export/route.ts) | `tests/unit/phase4-admin-crm.test.ts` (formula prefixes, RFC 4180 quoting, exact 50,000 / 50,001 truncation boundary) | Complete |
| Production deployment (Vercel + Supabase live site) | Live at `https://leaddesk-jet.vercel.app` (guide in [DEPLOYMENT.md](./DEPLOYMENT.md)) | Verified `READY` on Vercel (`a252b79`), security headers active, live `POST /api/leads` (`201` new / `200` duplicate / `400` invalid), and unauthenticated `/api/admin/leads` (`401`) | Complete |

---

## Part 2: Automated Tests

| Requirement | Implementation | Test / Verification Evidence | Status |
|---|---|---|---|
| At least 5 meaningful automated tests (target 15+) | Vitest 5 suite in [vitest.config.mts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/vitest.config.mts): `tests/unit/phase1-utilities.test.ts`, `phase2-lead-intake.test.ts`, `phase3-auth.test.ts`, `phase4-admin-crm.test.ts`, `phase5-webhooks-cron.test.ts` | **`60/60` passing tests** (`5/5` files) covering valid/invalid submissions, honeypot, rate limiting, duplicates, cross-lead conflict, scrypt password hashing, login/logout/session/CSRF, `SameSite=Strict`, `verifySameOrigin` spoofing, `SUPABASE_URL` HTTPS check, `last_seen_at` throttling, CSV formula neutralization, 50,000-row truncation boundary, SSRF/IPv6/DNS pinning, 4 KB response cap, webhook retries/fencing, and GET/POST cron auth. | Complete |
| Database integration tests | Live PostgreSQL 17 RPC test pass executed in Phase 1 (13 suites, cleaned to 0 rows) + controlled Phase 2 live API test (12 synthetic rows cleaned after approval) | Actual executions verified via Supabase MCP; no persistent mock database used | Complete |
| Live E2E browser automation (Playwright) | Not included in current scope | Manual browser verification performed for Phases 2–4 | Pending |

---

## Part 3: Security Bug Hunt & Corrected Login Design

> **Framework note:** The live LeadDesk application is built with **Next.js 16 App Router + Supabase PostgreSQL** (it does **not** use Express). Below is the audit and standalone corrected version of the **assignment's supplied Express login example**, followed by how the actual LeadDesk codebase enforces the same controls.

### Original Vulnerable Express Example (Supplied by Assignment)

```js
app.post('/api/login', async (req, res) => {
  const user = await db.users.findOne({ email: req.body.email, password: req.body.password });
  if (user) {
    res.cookie('auth', user._id);
    return res.json({ ok: true, user });
  }
  res.json({ ok: false, error: 'Wrong password for ' + req.body.email });
});
```

### Bugs & Security Problems Found

1. **Plaintext password comparison / unsafe storage assumption:** Queries `password: req.body.password` directly, assuming plaintext passwords are stored in the database instead of salted slow password hashes.
2. **No input validation:** Trusts `req.body.email` and `req.body.password` without checking types, non-empty bounds, or email format (risking malformed queries or NoSQL operator injection if objects are passed).
3. **No rate limiting:** Allows unlimited login attempts, enabling automated brute-force and credential-stuffing attacks.
4. **Predictable user ID as auth cookie:** Stores raw `user._id` directly in the `auth` cookie, allowing attackers who learn or guess an ID to impersonate that user.
5. **Missing cookie security flags:** Omits `HttpOnly` (exposes cookie to XSS), `Secure` (allows plaintext HTTP transmission), and `SameSite` (weakens CSRF protection).
6. **No session expiry, rotation, or revocation:** Issues a permanent identifier with no server-side session record, expiration time, fresh token rotation on login, or logout invalidation.
7. **Full database user object returned:** Sends `res.json({ ok: true, user })`, leaking internal fields such as password hashes, reset tokens, or private metadata.
8. **Account/email enumeration:** Error messaging distinguishes password failure phrasing for submitted emails instead of returning a single generic message.
9. **Reflected user-controlled email in error:** Concatenates `req.body.email` directly into the error string (`'Wrong password for ' + req.body.email`), reflecting untrusted input.
10. **Missing HTTP `401` status on failure:** Calls `res.json(...)` with default HTTP `200 OK` on failed logins instead of `401 Unauthorized`.
11. **Missing database error handling:** Has no `try/catch` around `db.users.findOne(...)`, risking unhandled promise rejections or leaked stack traces/internal errors.
12. **Missing secure session verification on subsequent requests:** Setting a cookie alone provides no server-side session lookup, expiry check, or revocation check on protected routes.

### Standalone Corrected Express Example

```js
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import cookieParser from 'cookie-parser';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';

const app = express();
app.use(express.json({ limit: '4kb' }));
app.use(cookieParser());

const SESSION_COOKIE = 'session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const BCRYPT_COST = 12;

// Generate a valid dummy hash once at startup using the same cost factor as
// real user password hashes (avoids inventing/hardcoding a static hash literal).
const DUMMY_HASH = await bcrypt.hash(
  crypto.randomBytes(32).toString('base64url'),
  BCRYPT_COST
);

const loginSchema = z.object({
  email: z.string().trim().max(254).email(),
  password: z.string().min(1).max(256),
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Too many login attempts. Please try again later.' },
});

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

app.post('/api/login', loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: 'Invalid login request.' });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();

  try {
    // Look up by validated email only; never query by raw password.
    const user = await db.users.findOne({ email: normalizedEmail });

    // Always run bcrypt.compare (using the startup dummy hash when absent)
    // to reduce timing differences between existing and non-existing accounts.
    const hashToCheck = user?.passwordHash ?? DUMMY_HASH;
    const passwordOk = await bcrypt.compare(parsed.data.password, hashToCheck);

    if (!user || !passwordOk) {
      return res.status(401).json({ ok: false, error: 'Invalid email or password.' });
    }

    // Rotate the current browser session only: if a session cookie is already
    // present AND belongs to the authenticated user, revoke it before issuing
    // a new one. (Scoping by userId prevents revoking another user's session;
    // other device sessions for the same user are intentionally left active.)
    const existingToken = req.cookies?.[SESSION_COOKIE];
    if (typeof existingToken === 'string' && existingToken.length >= 32) {
      await db.sessions.updateOne(
        { tokenHash: sha256Hex(existingToken), userId: user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
    }

    // Generate a fresh cryptographically random opaque token and store only
    // its SHA-256 hash server-side with an expiry timestamp.
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await db.sessions.insertOne({
      tokenHash,
      userId: user._id,
      createdAt: new Date(),
      expiresAt,
      revokedAt: null,
    });

    // Production MUST be served over HTTPS so Secure cookies are sent by browsers.
    res.cookie(SESSION_COOKIE, rawToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      maxAge: SESSION_TTL_MS,
    });

    // Return only sanitized, non-sensitive user fields.
    return res.status(200).json({
      ok: true,
      user: {
        id: String(user._id),
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    console.error('[login] Unexpected error:', err instanceof Error ? err.name : 'unknown');
    return res.status(500).json({ ok: false, error: 'Authentication is temporarily unavailable.' });
  }
});

// Subsequent protected requests must verify the session server-side:
async function requireAuth(req, res, next) {
  const rawToken = req.cookies?.[SESSION_COOKIE];
  if (typeof rawToken !== 'string' || rawToken.length < 32) {
    return res.status(401).json({ ok: false, error: 'Authentication required.' });
  }

  try {
    const session = await db.sessions.findOne({ tokenHash: sha256Hex(rawToken) });
    if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date()) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    req.session = session;
    return next();
  } catch {
    return res.status(500).json({ ok: false, error: 'Authentication is temporarily unavailable.' });
  }
}
```

### How LeadDesk Implements These Protections (Next.js 16 + Supabase PostgreSQL)

| Security Control | LeadDesk Implementation |
|---|---|
| **Password hashing & verification** | Colon-delimited `scrypt:<N>:<r>:<p>:<saltHex>:<keyHex>` in `ADMIN_PASSWORD_HASH`; bounded Node.js `crypto.scrypt` (`maxmem=128 MB`) + `timingSafeEqual` ([password.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/password.ts)). |
| **Input validation & rate limiting** | Zod v4 `adminLoginSchema` ([validation.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/validation.ts)) + DB-backed `check_rate_limit()` (5 attempts / 15 min / HMAC-hashed IP, HTTP `429` + `Retry-After`). |
| **Opaque session & cookies** | 32-byte random token stored only as SHA-256 hash in `admin_sessions`; `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` in production ([auth.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/auth.ts)). |
| **Expiry, revocation & CSRF** | DB-backed `expires_at` (`1–168h`), `revoked_at` on logout, throttled `last_seen_at`, mandatory server-side verification on `/api/admin/**` ([admin-auth-server.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/admin-auth-server.ts)), plus Origin/Referer + constant-time `x-csrf-token`. |
| **Error handling & headers** | Generic `Invalid credentials.` on `401`, no internal/DB leaks, `Cache-Control: no-store`, `poweredByHeader: false`, and global security headers ([next.config.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/next.config.ts)). |

- **Status:** **Complete** (verified by `tests/unit/phase3-auth.test.ts` + live login verification + Phase 6 audit).

---

## Part 4: Scalability Answer (50,000 Leads/Day & 20 Staff)

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| ≤200-word analytical answer identifying what breaks first and what changes to make | Dedicated section 12 in [README.md](./README.md) | Analytically reviewed against actual code & live Supabase schema/advisors; explicitly states no synthetic 50k/day load benchmarks were executed | Complete |

---

## Part 5: Setup Instructions, Improvements & AI Disclosure

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| Local setup, env var names only, DB setup, admin password hash generation | [README.md](./README.md), [.env.example](./.env.example), [DEPLOYMENT.md](./DEPLOYMENT.md), [hash-password.mjs](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/scripts/hash-password.mjs) | Audited with zero secret values exposed | Complete |
| Improvements possible with two additional days | Section 13 in [README.md](./README.md) | Grounded in actual codebase audit findings | Complete |
| Exact AI assistance disclosure | Section 14 in [README.md](./README.md) | Transparent breakdown of AI vs human contributions | Complete |

---

## X1: SOP-07 — End-of-Day Team Status Update (Team Communication SOP)

> **Important:** LeadDesk does **not** include an automatic Slack/Teams/WhatsApp team-channel posting integration, and **no message is claimed to have been posted in any team channel**. X1 is a manual team communication SOP defined by the assessment.

| Field | Specification |
|---|---|
| **Purpose** | Share a concise end-of-day progress, blocker, and next-step update in the team channel. |
| **Cadence** | Every working day at **18:30 IST** (`Asia/Kolkata`). |
| **Backup escalation rule** | If blocked for **more than 4 hours**, tag the **backup**, **not the founder**. |
| **Owner** | Developer / intern assigned to LeadDesk. |
| **Verification status** | **Partially Verified** — SOP format, 18:30 IST cadence, backup escalation rule, and verified-work example are documented here; no automated team-channel bot exists and no channel post is claimed to have occurred. |

**Exact required message format:**

```text
Done: <max 3 items> | Blocked: <item or 'none'> | Next: <first task tomorrow> | Hours: <number>
```

**Example EOD update (based only on verified LeadDesk work; not claimed posted):**

```text
Done: Deployed LeadDesk to Vercel (a252b79), verified live webhook delivery (HTTP 200) and 5-min retry worker, verified GET /api/cron/daily auth (401/200) and Asia/Kolkata summary | Blocked: none | Next: Confirm first automatic Vercel Cron daily execution and commit updated docs | Hours: [actual hours]
```

---

## X2: Daily / Weekly Automation Workflow

```mermaid
flowchart LR
  T["Trigger: Vercel Cron 03:30 UTC / cron-job.org every 5m"] --> S1["1. Scheduler calls /api/cron/daily or /api/cron/webhooks with CRON_SECRET"]
  S1 --> S2["2. Verify CRON_SECRET (constant-time)"]
  S2 -->|401/500| F1["Alert operator (cron auth/config issue)"]
  S2 -->|200| S3["3. Query get_daily_summary() IST OR claim_due_webhook_events()"]
  S3 --> S4["4. Deliver webhook POST (DNS-pinned, HMAC, Idempotency-Key) & record_webhook_attempt()"]
  S4 -->|5xx/429/timeout| S5["Retry with backoff (30s..1h, max 5)"]
  S5 -->|Exhausted or 4xx| F2["Mark dead_letter & notify human"]
  S4 -->|2xx| S6["Mark delivered"]
  S3 --> H1["5. Human check (SOP-07): review new leads, conflict flags, dead_letter count"]
```

| Aspect | Details |
|---|---|
| **Triggers** | **Event-driven:** `after()` best-effort webhook attempt immediately after a lead transitions to `qualified`. **Daily (Vercel Cron):** `03:30 UTC` (`09:00 AM IST` window) → `GET /api/cron/daily`. **Periodic retry (cron-job.org):** every **5 minutes** → `POST /api/cron/webhooks`. **Weekly:** Monday review of `dead_letter` backlog, duplicate conflict messages, and `cleanup_expired_security_records()`. |
| **Ordered steps** | 1. Scheduler invokes protected endpoint with `x-cron-secret` / `Authorization: Bearer`. 2. Endpoint verifies secret in constant time (`no-store`). 3. DB RPC executes atomically (`get_daily_summary` or `claim_due_webhook_events`). 4. Webhook worker resolves/pins DNS, sends signed JSON POST, caps response at 4 KB, and calls `record_webhook_attempt`. 5. Human reviews daily counts, uncontacted leads, conflicts, and any `dead_letter` events. |
| **Tools** | Next.js Route Handlers, Supabase PostgreSQL RPCs, **Vercel Cron** (`GET /api/cron/daily`), **cron-job.org** (`POST /api/cron/webhooks`, every 5 minutes), external HTTPS webhook receiver, team chat (manual SOP-07 update). |
| **Human checks** | Confirm `total_leads_created` looks sane, follow up on `new` leads >24h old, inspect cross-lead duplicate conflict flags inside the Lead Details drawer, and resolve any `dead_letter` events using [OPERATIONS.md](./OPERATIONS.md). |
| **Failure detection** | Non-`200` HTTP status from cron scheduler alerts (`401` = bad secret, `500` = missing/short config, `503` = unconfigured/blocked webhook URL); `webhook_events.status = 'dead_letter'` and `webhook_attempts` error logs; stale `processing` locks (>300s) auto-reclaimed. |
| **Verification status** | **Partially Verified** — Core endpoints, RPCs, retries, and runbook are implemented; live `POST /api/cron/webhooks` (running every 5 minutes), live webhook delivery (`HTTP 200`), and authorized/unauthenticated `GET /api/cron/daily` checks are verified. The **first automatic scheduled execution** of `GET /api/cron/daily` on Vercel Cron (`30 3 * * *` UTC) has not fired yet. |

---

## X3: Qualified Webhook, Retries & Protected Daily Summary

| Requirement | Implementation (Files / API / DB) | Test / Verification Evidence | Status |
|---|---|---|---|
| Transactional `lead.qualified` outbox created on every qualification (incl. re-qualification) | `update_lead_status_atomic()` in [0001_initial_schema.sql](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/supabase/migrations/0001_initial_schema.sql) | Live PG 17 test suite (Phase 1) verified outbox creation and re-qualification new idempotency key | Complete |
| Async webhook worker, HMAC signing, idempotency key, retries, attempt tracking, fencing, SSRF/DNS pinning | [webhook-worker.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/webhook-worker.ts), [webhook-worker-server.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/webhook-worker-server.ts), [webhooks/route.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/api/cron/webhooks/route.ts), [status/route.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/api/admin/leads/%5Bid%5D/status/route.ts) | Unit & local loopback pinning tests (`tests/unit/phase5-webhooks-cron.test.ts`, A1–A7) **plus live production verification**: webhook retry worker runs every 5 minutes (`POST /api/cron/webhooks` → `HTTP 200`) and delivered a `lead.qualified` event on attempt 1 (`HTTP 200`, `355 ms`, `0` errors). | Complete |
| Secret-protected daily summary endpoint (`GET` & `POST /api/cron/daily`, `Asia/Kolkata`, yesterday by default) | [cron-auth.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/cron-auth.ts), [daily-summary.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/lib/daily-summary.ts), [daily/route.ts](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/src/app/api/cron/daily/route.ts), `get_daily_summary()`, [vercel.json](file:///c:/Users/OMKAR%20ANDHALE/Downloads/leaddesk/leaddesk/vercel.json) | Unit tests + live PG 17 check + live production `GET /api/cron/daily` verified (`401` unauthenticated / `200` authorized with `Asia/Kolkata` previous-day summary); Vercel Cron active at `30 3 * * *` UTC (**first automatic scheduled execution has not occurred yet**). | Partially Verified |
| Non-developer operations guide | [OPERATIONS.md](./OPERATIONS.md) | Reviewed for accuracy and zero secret values | Complete |
