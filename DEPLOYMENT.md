# LeadDesk Deployment & Production Guide

> **Status:** **Deployed and live in production** at **`https://leaddesk-jet.vercel.app`** (commit `a252b79`, Vercel Cron configured via [vercel.json](./vercel.json)). Production smoke checks, `GET /api/cron/daily` authentication/summary (`401` unauth / `200` auth), live webhook delivery (`HTTP 200`), and the 5-minute `POST /api/cron/webhooks` retry worker (`HTTP 200`) have been verified. The **first automatic scheduled execution** of `GET /api/cron/daily` will fire at the next `03:00–03:59 UTC` (`08:30–09:29 IST`) window. Never commit `.env.local` or paste real secrets into GitHub, chat, or tickets.

---

## 1. Supabase Configuration

1. Confirm your production Supabase project is active and healthy.
2. Verify [supabase/migrations/0001_initial_schema.sql](./supabase/migrations/0001_initial_schema.sql) is applied (via Supabase CLI `supabase db push` or SQL Editor).
   - Expected state: 7 tables (`leads`, `enquiry_messages`, `lead_status_history`, `webhook_events`, `webhook_attempts`, `rate_limit_hits`, `admin_sessions`), RLS enabled with 0 policies, `anon`/`authenticated` revoked, and 9 functions deployed.
3. In **Supabase Dashboard → Project Settings → API**, obtain:
   - Project URL (must start with `https://`) → for `SUPABASE_URL`
   - Secret / `service_role` key → for `SUPABASE_SERVICE_ROLE_KEY` (keep strictly server-side; **do NOT prefix with `NEXT_PUBLIC_`**).
4. Recommended: Enable **Point-in-Time Recovery / automated daily backups** on your Supabase plan if storing production customer leads.

---

## 2. Environment Variable Names (Values Never Committed)

Configure these in **Vercel → Project Settings → Environment Variables** (Production & Preview as needed):

| Variable Name | Required | Notes |
|---|---|---|
| `SUPABASE_URL` | Yes | Must use `https://` in production (enforced by `validateSupabaseAdminUrl`). |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Privileged server-only key; mark as sensitive in Vercel. |
| `ADMIN_PASSWORD_HASH` | Yes | Output of `npm run hash:password` (colon-delimited `scrypt:...`). |
| `IP_HASH_SECRET` | Yes | 32-byte random hex string for HMAC-SHA256 IP hashing. |
| `CRON_SECRET` | Yes (for cron) | 32-byte random hex string (minimum 16 characters enforced in production). |
| `QUALIFIED_WEBHOOK_URL` | Yes (for webhooks) | Must be a public `https://` URL (no private/loopback/metadata IPs or credentials). |
| `QUALIFIED_WEBHOOK_SECRET` | Recommended | 32-byte random hex string for `X-LeadDesk-Signature` HMAC verification. |
| `APP_URL` | Recommended | Canonical production URL (e.g. `https://<your-domain>`), used for strict `Origin` checks. |
| `ADMIN_SESSION_TTL_HOURS` | Optional | Integer `1–168` (default `24`). |

Generate strong random secrets locally (do not share output):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 3. Admin Password Hash Setup

1. Run locally:
   ```bash
   npm run hash:password
   ```
2. Copy the generated `scrypt:<N>:<r>:<p>:<saltHex>:<keyHex>` string directly into `ADMIN_PASSWORD_HASH` in Vercel.
3. Share the plaintext test admin password with reviewers **only via a separate secure channel** (e.g., email), never in GitHub or documentation.
4. Rotate immediately after the assessment by generating a new hash, updating `ADMIN_PASSWORD_HASH` in Vercel, redeploying, and revoking existing rows in `admin_sessions`.

---

## 4. Vercel Deployment Steps (For Future Deployments / Fresh Copies)

LeadDesk is already deployed to Vercel at **`https://leaddesk-jet.vercel.app`**. Use these steps only when deploying a fresh copy or re-creating the project:

1. Push the reviewed `main` branch to GitHub (`git push origin main`).
2. Import the GitHub repository into **Vercel**:
   - **Framework Preset:** Next.js
   - **Root Directory:** *(leave blank if repo root matches `package.json`)*
   - **Build Command:** `npm run build`
   - **Install Command:** `npm install`
3. Add all environment variables from Section 2 **before** triggering a new deployment.
4. Notice: On Vercel, trusted proxy headers (`x-vercel-forwarded-for`, `x-real-ip`) are automatically populated at the edge, enabling accurate per-IP rate limiting (5 enquiries/hr, 5 logins/15m).
5. Verify after deployment:
   - `/` loads cleanly and returns the security headers from `next.config.ts`.
   - `/admin` redirects unauthenticated requests to `/admin/login`.
   - `/api/admin/leads` returns `401` when unauthenticated.
   - Login works with `SameSite=Strict`, `HttpOnly`, and `Secure` cookie flags.

---

## 5. Cron Scheduler Configuration

### Option A: Vercel Cron (for `GET /api/cron/daily`)
Vercel Cron automatically sends `GET` requests with `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is configured in Vercel Environment Variables.

Active [vercel.json](./vercel.json) *(already committed and deployed — note Hobby plans limit cron frequency to once per day)*:

```json
{
  "crons": [
    {
      "path": "/api/cron/daily",
      "schedule": "30 3 * * *"
    }
  ]
}
```

- `30 3 * * *` (03:30 UTC) equals **09:00 AM IST (`Asia/Kolkata`)** daily.
- Do **not** append `?secret=...` to cron URLs; `/api/cron/daily` intentionally rejects query-string secrets.

### Option B: External Scheduler (cron-job.org — active for `POST /api/cron/webhooks` every 5 min)
Because `POST /api/cron/webhooks` runs every **5 minutes** for reliable webhook retries and crash recovery, production uses **cron-job.org** sending:
- **Method:** `POST`
- **URL:** `https://leaddesk-jet.vercel.app/api/cron/webhooks` *(replace with your domain for a fresh copy)*
- **Header:** `x-cron-secret: <CRON_SECRET>` *(or `Authorization: Bearer <CRON_SECRET>`)*
- **Timeouts:**
  - **cron-job.org configured timeout:** `30` seconds (free-tier maximum).
  - **Webhook worker batch deadline:** `25` seconds (`WEBHOOK_BATCH_DEADLINE_MS`).
  - **Vercel route `maxDuration`:** `60` seconds.

---

## 6. Webhook Destination Configuration

1. Confirm your receiver endpoint:
   - Uses public **HTTPS** (redirects are disabled; `3xx` marks `dead_letter`).
   - Responds with HTTP `2xx` quickly (under `10s` timeout).
   - Deduplicates requests using the `Idempotency-Key` header.
2. Verify HMAC signature on the receiver if `QUALIFIED_WEBHOOK_SECRET` is set:
   - Read `X-LeadDesk-Timestamp` and raw request body string.
   - Compute `HMAC-SHA256(QUALIFIED_WEBHOOK_SECRET, "<timestamp>.<rawBody>")` as lowercase hex.
   - Compare constant-time against `X-LeadDesk-Signature` (`sha256=<hex>`).
   - Reject timestamps older than ±5 minutes to prevent replay attacks.
3. Test with one synthetic lead marked `TEST`, transition to `qualified`, confirm receipt in the receiver, and confirm `webhook_events.status = 'delivered'` and `webhook_attempts.http_status = 200`.

---

## 7. Production Security Checklist

- [ ] `.env.local` is absent from Git (`git ls-files .env.local` returns empty).
- [ ] Zero `NEXT_PUBLIC_` Supabase or secret variables exist.
- [ ] `SUPABASE_URL` uses `https://`.
- [ ] `ADMIN_PASSWORD_HASH` uses colon-delimited `scrypt:...` format.
- [ ] `IP_HASH_SECRET`, `CRON_SECRET` (≥16 chars), and `QUALIFIED_WEBHOOK_SECRET` are distinct random 32-byte hex values.
- [ ] `APP_URL` matches the canonical production `https://` origin.
- [ ] Public form returns `201` for new lead, `200` for 24h duplicate, `400` for invalid phone/email/honeypot, and `429` after 5 submissions/hr.
- [ ] Admin cookie shows `HttpOnly`, `Secure`, `SameSite=Strict`, and `Path=/` in DevTools.
- [ ] Unauthenticated `GET /api/admin/leads` and `POST /api/cron/webhooks` return `401`.
- [ ] Security headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`, `Content-Security-Policy`) are present and `X-Powered-By` is absent.
- [x] `npm audit --audit-level=high` ran on the current release and reported **0 vulnerabilities** — rerun before future releases or dependency updates.
- [ ] Remember: `npm run build` outputs Google Font requests and requires network access during build.

---

## 8. Monitoring & Operational Checks

- **Webhook health:** Periodically query `SELECT status, count(*) FROM public.webhook_events GROUP BY status;` in Supabase SQL Editor and alert if `dead_letter > 0`.
- **Duplicate conflicts:** Review `enquiry_messages` rows where `conflict_lead_id IS NOT NULL` in the Lead Details drawer.
- **Logs:** Monitor Vercel Runtime Logs for `[api/leads]`, `[admin-auth]`, `[api/cron/daily]`, and `[webhook-worker]` errors (logs intentionally redact secrets, raw tokens, and PII payloads).
- **Daily report verification:** Check scheduler run history shows HTTP `200` with `"timezone": "Asia/Kolkata"`.
- See [OPERATIONS.md](./OPERATIONS.md) for non-developer recovery steps.

---

## 9. Database Cleanup Scheduling

`public.cleanup_expired_security_records(p_session_retention_days, p_rate_limit_retention_hours)` prunes only expired/revoked `admin_sessions` (default >30 days old) and old `rate_limit_hits` (default >24 hours old). It **never** touches `leads`, `enquiry_messages`, `lead_status_history`, `webhook_events`, or `webhook_attempts`.

Schedule it weekly (for example via Supabase `pg_cron` once enabled):

```sql
select cron.schedule(
  'leaddesk-security-cleanup',
  '0 2 * * 0', -- Sundays at 02:00 UTC
  $$select public.cleanup_expired_security_records(30, 24);$$
);
```

---

## 10. Rollback Procedure

1. **Application rollback (Vercel):**
   - Open **Vercel → Deployments**, select the previous verified deployment, and click **Promote to Production** (instant zero-rebuild rollback).
   - Alternatively, revert the commit locally (`git revert <commit>`) and redeploy.
2. **Environment variable rollback:**
   - Restore the previous value in Vercel Environment Variables and trigger a redeploy.
   - If a secret may have leaked, **rotate** it rather than restoring the leaked value (and truncate/revoke `admin_sessions` if rotating auth secrets).
3. **Database rollback:**
   - LeadDesk Phase 6 makes **no schema changes**. For future migrations, keep migrations additive/backward-compatible and rely on Supabase backups / PITR rather than destructive rollbacks.
4. **Pause automation quickly:**
   - Pause the external scheduler calling `/api/cron/webhooks` or unset `QUALIFIED_WEBHOOK_URL` — qualified leads remain safely stored in `webhook_events` as `pending` until automation resumes.
