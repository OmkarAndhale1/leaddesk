# LeadDesk Operations Guide

This guide is written for **non-developers** (operations staff, founders, or evaluators) who manage LeadDesk's automated alerts and daily reports. Never share or commit real secret values to GitHub, chat, or screenshots.

---

## 1. What runs automatically (and what needs setup)

LeadDesk has two automated backend workflows:

1. **Qualified Lead Webhook** — When an admin marks a lead as **Qualified**, LeadDesk saves a notification event (`lead.qualified`) inside the database in the same step. That notification is sent to your external CRM, Slack/Zapier webhook, or automation tool as a JSON `POST` request.
2. **Daily Summary Report** — A protected report endpoint (`GET` or `POST /api/cron/daily`) that summarizes **yesterday's** leads and status changes in **India Standard Time (`Asia/Kolkata`)**.

> **Current production setup (`https://leaddesk-jet.vercel.app`):** After a lead is qualified, LeadDesk attempts an **immediate best-effort delivery** right after saving the status. **Both schedulers are configured:**
> - **Daily Summary Report (Vercel Cron):** `GET /api/cron/daily`, schedule `30 3 * * *` (`03:30 UTC`, `09:00 AM IST` window). Manually verified (`200` authorized, `401` unauthenticated); the **first automatic daily execution remains pending verification**.
> - **Webhook Retry Worker (cron-job.org):** `POST /api/cron/webhooks`, every **5 minutes** (verified returning `HTTP 200`, with live webhook delivery verified `HTTP 200`).
>
> *(For a fresh self-hosted copy, scheduled retries and daily reports will not run automatically until you configure those schedulers.)*

---

## 2. Environment variables to configure

Set these in **`.env.local`** for local testing or in **Vercel → Project Settings → Environment Variables** for production (never commit `.env.local`):

| Variable | Purpose | Requirement |
|---|---|---|
| `QUALIFIED_WEBHOOK_URL` | The external HTTPS address that receives qualified lead notifications. | Must use **HTTPS** in production (cannot point to `localhost` or private IP addresses). |
| `QUALIFIED_WEBHOOK_SECRET` | Optional shared signing key so the receiving system can verify the message genuinely came from LeadDesk. | Generate a random 32-byte hex string. Never paste into email or GitHub. |
| `CRON_SECRET` | Private password protecting `GET`/`POST /api/cron/daily` and `POST /api/cron/webhooks`. | Required. Generate a separate random 32-byte hex string. |

To generate a strong random secret (ask a developer or run locally in a terminal):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Redeploy (or restart `next dev`) whenever you change environment variables.

---

## 3. How the webhook worker runs and avoids duplicates

- **Immediate attempt:** Changing a lead's status to **Qualified** creates an outbox row (`webhook_events`) inside the same transaction. If `QUALIFIED_WEBHOOK_URL` is configured, LeadDesk makes one immediate background attempt after returning the API response.
- **Retry schedule (external scheduler):** Configure a scheduler to send `POST /api/cron/webhooks` every **1 to 5 minutes** with header:
  - `x-cron-secret: <your CRON_SECRET>` *(or `Authorization: Bearer <your CRON_SECRET>`)*
- **Overlapping runs are safe:** The database uses row locking (`SKIP LOCKED`) so two overlapping worker runs will not process the same event at the same time.
- **Duplicate protection:** Every outbound webhook includes a unique `Idempotency-Key` header (for example `lead:<lead-id>:qualified:1`). If a lead is later moved away from Qualified and qualified **again**, a brand-new event (`...:qualified:2`) is created.
- **What is sent (and never sent):** Only event details and basic lead contact/budget fields are sent. Client IP hashes, admin passwords, session cookies, and database credentials are **never** included.
- **Signature header:** If `QUALIFIED_WEBHOOK_SECRET` is configured, requests include `X-LeadDesk-Timestamp` and `X-LeadDesk-Signature: sha256=<hex>` computed over `<timestamp>.<raw-json-body>`.

---

## 4. Retry policy and dead-letter events

Every attempt is recorded in the `webhook_attempts` table with its timestamp, HTTP status, duration, and error message.

| Receiving server response | LeadDesk action |
|---|---|
| `200`–`299` (Success) | Marked **`delivered`**. No more retries. |
| `408`, `429`, `500`–`599`, network error, or timeout (10s) | Marked **`failed`** and retried with **exponential backoff**: ~30s, ~1m, ~2m, ~4m, up to 1 hour. (For `429`, honors a numeric `Retry-After` header capped between 5s and 1 hour.) |
| Permanent `4xx` (`400`, `401`, `403`, `404`, `410`, `422`, etc.) or unexpected `3xx` redirect | Marked **`dead_letter`** immediately — retrying a broken URL or bad API key will not help. |
| Retryable error after **5 attempts** | Marked **`dead_letter`** so it stops retrying forever. |

### What a `dead_letter` event means
A **`dead_letter`** event did **not** lose your lead — the lead is still safely saved and Qualified in LeadDesk. It simply means the external webhook failed permanently (or ran out of retries) and needs attention.

### How to check delivery status & dead-letter events
1. **In the LeadDesk Admin Dashboard:** Open `/admin`, click **View** on a Qualified lead, and scroll to **Qualification webhook events** to see its status (`pending`, `processing`, `delivered`, `failed`, or `dead_letter`) and attempt count.
2. **In Supabase Dashboard (for full failed list):** Open **Table Editor → `webhook_events`** and filter by `status = dead_letter` or `status = failed`. Open **`webhook_attempts`** and filter by `event_id` to see the exact HTTP status and error message from each attempt.

### How to respond to a webhook failure
1. **Check the destination service:** Confirm `QUALIFIED_WEBHOOK_URL` is online, accepts `POST` JSON requests, uses HTTPS, and has valid authentication if expected.
2. **Check the latest error in `webhook_attempts`:**
   - `404` / `410`: URL is wrong or deleted. Fix `QUALIFIED_WEBHOOK_URL`.
   - `401` / `403`: Destination rejected auth/signature. Verify `QUALIFIED_WEBHOOK_SECRET` matches the receiver.
   - `5xx` / timeout: Destination had an outage. Usually recovers automatically on the next retry.
3. **Verify recovery:** Once the destination is fixed, ask a developer to reset any `dead_letter` event (or manually trigger the webhook batch) so it is delivered cleanly.

---

## 5. Daily summary report (`GET` / `POST /api/cron/daily`)

Returns **yesterday's** summary in **`Asia/Kolkata` (IST)** timezone:
- Total new leads created (`total_leads_created`)
- New leads grouped by status (`new`, `contacted`, `qualified`, `lost`)
- New leads grouped by budget tier (`under_50k`, `50k_to_2l`, `2l_to_5l`, `5l_to_10l`, `above_10l`)
- Status transitions (`total`, `by_to_status`, and `by_pair` such as `new->qualified`)

### How to trigger it manually

Replace `<APP_URL>` and `<CRON_SECRET>` locally (do not paste real secrets into chat or tickets):

```powershell
# Yesterday in Asia/Kolkata (default)
curl.exe -X POST "<APP_URL>/api/cron/daily" -H "x-cron-secret: <CRON_SECRET>"

# Specific IST calendar date
curl.exe -X POST "<APP_URL>/api/cron/daily" `
  -H "x-cron-secret: <CRON_SECRET>" `
  -H "Content-Type: application/json" `
  -d '{"date":"2026-12-18"}'
```

### How to verify the daily report
- Response returns HTTP **`200`** with `"ok": true`, `"timezone": "Asia/Kolkata"`, `"window_start"`, and `"window_end"` (midnight-to-midnight IST converted to UTC).
- Missing or wrong `CRON_SECRET` returns HTTP **`401 Unauthorized`**.
- Invalid calendar dates (such as `2026-02-31`) return HTTP **`400`**.

To run it automatically every morning at **9:00 AM IST** (`03:30 UTC`), configure your scheduler to send `GET` or `POST <APP_URL>/api/cron/daily` with `Authorization: Bearer` or `x-cron-secret` at cron schedule `30 3 * * *`.

---

## 6. Common errors and recovery

| Symptom | Likely cause | What to do |
|---|---|---|
| `401 Unauthorized` on cron endpoints | Missing or mismatched `CRON_SECRET` header. | Confirm your scheduler sends `x-cron-secret` or `Authorization: Bearer` matching the server's `CRON_SECRET`. |
| `500 Cron endpoint is temporarily unavailable` | `CRON_SECRET` is missing or still a placeholder. | Set `CRON_SECRET` in `.env.local` / Vercel and restart/redeploy. |
| Webhook worker returns `"configured": false` | `QUALIFIED_WEBHOOK_URL` is blank, invalid, uses HTTP in production, or targets a private IP. | Set a valid public **HTTPS** URL in `QUALIFIED_WEBHOOK_URL`. |
| Events stay `pending` | Scheduler calling `POST /api/cron/webhooks` is not configured or stopped. | Trigger `POST /api/cron/webhooks` manually with `CRON_SECRET`, and verify your scheduler is active. |
| Events stuck in `processing` | A previous delivery worker crashed mid-request. | Wait 5 minutes — `claim_due_webhook_events` automatically reclaims stale locks older than 300 seconds. |

---

## 7. Actions that require a developer

Please involve a developer for:
- Re-queueing a **`dead_letter`** webhook event back to `pending` (after fixing the receiver).
- Rotating `ADMIN_PASSWORD_HASH`, `IP_HASH_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, or database schema changes.
- Updating `cleanup_expired_security_records()` scheduling for long-term session/rate-limit pruning.
- Checking server logs if an endpoint returns HTTP `500`.
- Changing retry limits (`max_attempts`) or adding new webhook event types.
