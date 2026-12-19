"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  History,
  IndianRupee,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  Webhook,
  X,
} from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import {
  BUDGET_TIER_LABELS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type LeadDetail,
  type LeadStatus,
} from "@/lib/types";

interface LeadDetailDrawerProps {
  leadId: string | null;
  csrfToken: string;
  onClose: () => void;
  onSelectLead: (id: string) => void;
  onStatusUpdated: (leadId: string) => void;
  onUnauthorized: () => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

export function LeadDetailDrawer(props: LeadDetailDrawerProps) {
  if (!props.leadId) return null;
  return (
    <LeadDetailDrawerContent
      key={props.leadId}
      leadId={props.leadId}
      csrfToken={props.csrfToken}
      onClose={props.onClose}
      onSelectLead={props.onSelectLead}
      onStatusUpdated={props.onStatusUpdated}
      onUnauthorized={props.onUnauthorized}
    />
  );
}

function LeadDetailDrawerContent({
  leadId,
  csrfToken,
  onClose,
  onSelectLead,
  onStatusUpdated,
  onUnauthorized,
}: Omit<LeadDetailDrawerProps, "leadId"> & { leadId: string }) {
  const [detail, setDetail] = useState<LeadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [nextStatus, setNextStatus] = useState<LeadStatus>("new");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{
    type: "success" | "info" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/admin/leads/${encodeURIComponent(leadId)}`, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        const data = (await res.json().catch(() => ({}))) as LeadDetail & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error ?? "Unable to load lead details.");
        }
        setDetail(data);
        setNextStatus(data.status);
        setNote("");
        setError(null);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load lead details right now."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [leadId, onUnauthorized]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleStatusSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;

    setSaving(true);
    setSaveMessage(null);

    try {
      const response = await fetch(
        `/api/admin/leads/${encodeURIComponent(detail.id)}/status`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            status: nextStatus,
            note: note.trim() ? note.trim() : undefined,
          }),
        }
      );

      if (response.status === 401) {
        onUnauthorized();
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        changed?: boolean;
        webhook_event_created?: boolean;
        detail?: LeadDetail;
        error?: string;
      };

      if (!response.ok) {
        setSaveMessage({
          type: "error",
          text: payload.error ?? "Unable to update lead status.",
        });
        return;
      }

      if (payload.detail) {
        setDetail(payload.detail);
        setNextStatus(payload.detail.status);
      }
      setNote("");

      if (!payload.changed) {
        setSaveMessage({
          type: "info",
          text: "Lead is already in this status — no duplicate history entry created.",
        });
      } else if (payload.webhook_event_created) {
        setSaveMessage({
          type: "success",
          text: "Status updated to Qualified and a webhook outbox event was queued atomically.",
        });
      } else {
        setSaveMessage({
          type: "success",
          text: "Status updated and recorded in status history.",
        });
      }

      onStatusUpdated(detail.id);
    } catch {
      setSaveMessage({
        type: "error",
        text: "Network error while updating status. Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  const originalMessage =
    detail && detail.messages.length > 0
      ? detail.messages[detail.messages.length - 1]
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-drawer-title"
    >
      <div
        className="fixed inset-0 bg-slate-900/40"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex h-full w-full max-w-2xl flex-col bg-white shadow-xl">
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <h2
              id="lead-drawer-title"
              className="truncate text-lg font-semibold text-navy"
            >
              {detail ? detail.full_name : "Lead details"}
            </h2>
            {detail && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <StatusBadge status={detail.status} />
                <span className="text-xs text-slate-500">
                  {detail.submission_count}{" "}
                  {detail.submission_count === 1 ? "enquiry" : "enquiries"}
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lead details"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading lead details…</span>
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          )}

          {!loading && detail && (
            <>
              {/* Contact & Metadata */}
              <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Lead information
                </h3>
                <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                  <div className="flex items-start gap-2">
                    <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div className="min-w-0">
                      <dt className="text-xs text-slate-500">Company</dt>
                      <dd className="truncate font-medium text-slate-900">
                        {detail.company_name}
                      </dd>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <IndianRupee className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-slate-500">Budget</dt>
                      <dd className="font-medium text-slate-900">
                        {BUDGET_TIER_LABELS[detail.budget_tier] ?? detail.budget_tier}
                      </dd>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div className="min-w-0">
                      <dt className="text-xs text-slate-500">Email</dt>
                      <dd className="break-all font-medium text-slate-900">
                        {detail.email}
                      </dd>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Phone className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-slate-500">Phone</dt>
                      <dd className="font-mono text-xs font-medium text-slate-900 pt-0.5">
                        +91 {detail.phone}
                      </dd>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-slate-500">Created (IST)</dt>
                      <dd className="text-xs text-slate-800">
                        {formatDateTime(detail.created_at)}
                      </dd>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-slate-500">Last updated (IST)</dt>
                      <dd className="text-xs text-slate-800">
                        {formatDateTime(detail.updated_at)}
                      </dd>
                    </div>
                  </div>
                </dl>
                <p className="mt-3 border-t border-slate-200 pt-2.5 text-[11px] text-slate-500">
                  Lead ID:{" "}
                  <code className="font-mono text-slate-700">{detail.id}</code>
                </p>
              </section>

              {/* Status Management */}
              <section className="rounded-xl border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-navy">
                  Update status
                </h3>
                <form onSubmit={handleStatusSubmit} className="mt-3 space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="lead-status-select"
                        className="mb-1 block text-xs font-medium text-slate-600"
                      >
                        New status
                      </label>
                      <select
                        id="lead-status-select"
                        value={nextStatus}
                        disabled={saving}
                        onChange={(e) => setNextStatus(e.target.value as LeadStatus)}
                        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                      >
                        {LEAD_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {LEAD_STATUS_LABELS[status]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="lead-status-note"
                        className="mb-1 block text-xs font-medium text-slate-600"
                      >
                        Note (optional)
                      </label>
                      <input
                        id="lead-status-note"
                        type="text"
                        maxLength={1000}
                        disabled={saving}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="e.g. Confirmed budget on call"
                        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                      />
                    </div>
                  </div>

                  {saveMessage && (
                    <div
                      role={saveMessage.type === "error" ? "alert" : "status"}
                      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                        saveMessage.type === "error"
                          ? "border-red-200 bg-red-50 text-red-800"
                          : saveMessage.type === "info"
                            ? "border-slate-200 bg-slate-50 text-slate-700"
                            : "border-emerald-200 bg-emerald-50 text-emerald-800"
                      }`}
                    >
                      {saveMessage.type === "error" ? (
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{saveMessage.text}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-navy px-4 text-sm font-medium text-white transition-colors hover:bg-navy-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:opacity-70"
                    >
                      {saving && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>Save status</span>
                    </button>
                  </div>
                </form>
              </section>

              {/* Original Enquiry */}
              <section>
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-slate-500" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-navy">
                    Original enquiry message
                  </h3>
                </div>
                <div className="mt-2 rounded-xl border border-slate-200 bg-white p-4">
                  <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">
                    {originalMessage ? originalMessage.message : detail.message}
                  </p>
                  {originalMessage && (
                    <p className="mt-2 text-xs text-slate-500">
                      Received {formatDateTime(originalMessage.created_at)}
                    </p>
                  )}
                </div>
              </section>

              {/* Complete Enquiry History */}
              <section>
                <h3 className="text-sm font-semibold text-navy">
                  Enquiry history ({detail.messages.length})
                </h3>
                {detail.messages.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">
                    No enquiry history entries recorded.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-3">
                    {detail.messages.map((msg) => (
                      <li
                        key={msg.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                msg.is_duplicate
                                  ? "border-amber-200 bg-amber-50 text-amber-800"
                                  : "border-slate-200 bg-white text-slate-700"
                              }`}
                            >
                              {msg.is_duplicate
                                ? `Duplicate (${msg.matched_on ?? "match"})`
                                : "Initial enquiry"}
                            </span>
                            <span className="text-xs text-slate-500">
                              {BUDGET_TIER_LABELS[msg.submitted_budget_tier] ??
                                msg.submitted_budget_tier}
                            </span>
                          </div>
                          <span className="text-xs text-slate-500">
                            {formatDateTime(msg.created_at)}
                          </span>
                        </div>

                        <p className="mt-2 whitespace-pre-wrap leading-6 text-slate-800">
                          {msg.message}
                        </p>

                        <p className="mt-2 text-xs text-slate-500">
                          Submitted as: {msg.submitted_name} ·{" "}
                          {msg.submitted_email} · +91 {msg.submitted_phone}
                        </p>

                        {msg.conflict_lead_id && (
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                            <span className="inline-flex items-center gap-1.5">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
                              Cross-lead conflict flagged (not auto-merged).
                            </span>
                            <button
                              type="button"
                              onClick={() => onSelectLead(msg.conflict_lead_id!)}
                              className="font-medium underline hover:text-navy"
                            >
                              View conflicting lead
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Status History Timeline */}
              <section>
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-slate-500" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-navy">
                    Status history ({detail.status_history.length})
                  </h3>
                </div>
                {detail.status_history.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">
                    No status transitions recorded yet.
                  </p>
                ) : (
                  <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
                    {detail.status_history.map((entry) => (
                      <li key={entry.id} className="relative">
                        <span
                          className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-navy"
                          aria-hidden="true"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            {entry.from_status ? (
                              <>
                                <span className="font-medium text-slate-600">
                                  {LEAD_STATUS_LABELS[entry.from_status]}
                                </span>
                                <ArrowRight className="h-3 w-3 text-slate-400" aria-hidden="true" />
                                <span className="font-semibold text-navy">
                                  {LEAD_STATUS_LABELS[entry.to_status]}
                                </span>
                              </>
                            ) : (
                              <span className="font-semibold text-navy">
                                Created as {LEAD_STATUS_LABELS[entry.to_status]}
                              </span>
                            )}
                            <span className="text-slate-400">·</span>
                            <span className="text-slate-500">
                              by {entry.changed_by}
                            </span>
                          </div>
                          <span className="text-xs text-slate-500">
                            {formatDateTime(entry.changed_at)}
                          </span>
                        </div>
                        {entry.note && (
                          <p className="mt-1 text-xs text-slate-600">
                            {entry.note}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {/* Read-only Outbox Events visibility */}
              {detail.webhook_events.length > 0 && (
                <section>
                  <div className="flex items-center gap-2">
                    <Webhook className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-navy">
                      Qualification webhook events ({detail.webhook_events.length})
                    </h3>
                  </div>
                  <ul className="mt-2 space-y-2">
                    {detail.webhook_events.map((ev) => (
                      <li
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-mono text-slate-700">
                            {ev.idempotency_key}
                          </span>
                          <span className="ml-2 text-slate-500">
                            Attempts: {ev.attempt_count}/{ev.max_attempts}
                          </span>
                        </div>
                        <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-medium capitalize text-slate-700">
                          {ev.status.replace("_", " ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
