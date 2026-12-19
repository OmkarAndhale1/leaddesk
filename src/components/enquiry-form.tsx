"use client";

import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Send,
} from "lucide-react";
import { BUDGET_TIER_OPTIONS } from "@/lib/types";
import { leadSubmissionSchema } from "@/lib/validation";

interface FormValues {
  full_name: string;
  email: string;
  phone: string;
  company_name: string;
  budget_tier: string;
  message: string;
  website: string;
}

interface SuccessResult {
  reference_id: string;
  is_duplicate: boolean;
  matched_on: "email" | "phone" | "both" | null;
  flagged_for_review: boolean;
  message: string;
}

const INITIAL_VALUES: FormValues = {
  full_name: "",
  email: "",
  phone: "",
  company_name: "",
  budget_tier: "",
  message: "",
  website: "",
};

const MAX_MESSAGE_LENGTH = 4000;

export function EnquiryForm() {
  const [values, setValues] = useState<FormValues>(INITIAL_VALUES);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState<SuccessResult | null>(null);

  function updateField(name: keyof FormValues, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
    if (formError) {
      setFormError(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = leadSubmissionSchema.safeParse(values);
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string" && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormError("Please fix the highlighted fields before submitting.");
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(values),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        reference_id?: string;
        is_duplicate?: boolean;
        matched_on?: "email" | "phone" | "both" | null;
        flagged_for_review?: boolean;
        message?: string;
        error?: string;
        fieldErrors?: Record<string, string>;
      };

      if (!response.ok) {
        if (payload.fieldErrors) {
          setFieldErrors(payload.fieldErrors);
        }
        setFormError(
          payload.error ??
            "We could not submit your enquiry right now. Please try again."
        );
        return;
      }

      setSuccess({
        reference_id: payload.reference_id ?? "",
        is_duplicate: Boolean(payload.is_duplicate),
        matched_on: payload.matched_on ?? null,
        flagged_for_review: Boolean(payload.flagged_for_review),
        message:
          payload.message ??
          "Thank you. Your enquiry has been received by our team.",
      });
      setValues(INITIAL_VALUES);
    } catch {
      setFormError(
        "Network error while submitting your enquiry. Please check your connection and try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  if (success) {
    const isFlagged = success.flagged_for_review;
    const isDuplicate = success.is_duplicate && !isFlagged;

    return (
      <div
        role="status"
        aria-live="polite"
        className={`rounded-xl border p-6 sm:p-8 ${
          isFlagged
            ? "border-amber-200 bg-amber-50/70"
            : "border-emerald-200 bg-emerald-50/60"
        }`}
      >
        <div className="flex items-start gap-3">
          {isFlagged ? (
            <AlertTriangle
              className="mt-0.5 h-6 w-6 shrink-0 text-amber-600"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600"
              aria-hidden="true"
            />
          )}
          <div className="space-y-3">
            <div>
              <h3 className="text-lg font-semibold text-navy">
                {isFlagged
                  ? "Enquiry received — flagged for review"
                  : isDuplicate
                    ? "Enquiry added to your existing thread"
                    : "Enquiry submitted successfully"}
              </h3>
              <p className="mt-1.5 text-sm leading-6 text-slate-700">
                {success.message}
              </p>
            </div>

            {success.reference_id && (
              <p className="text-xs text-slate-600">
                Reference ID:{" "}
                <code className="rounded bg-white px-2 py-0.5 font-mono text-slate-800 border border-slate-200">
                  {success.reference_id}
                </code>
              </p>
            )}

            <button
              type="button"
              onClick={() => setSuccess(null)}
              className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
            >
              Submit another enquiry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5">
      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
            aria-hidden="true"
          />
          <span>{formError}</span>
        </div>
      )}

      {/* Visually hidden honeypot field to catch automated spam bots */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -left-[9999px] top-0 h-px w-px overflow-hidden opacity-0"
      >
        <label htmlFor="website">Website</label>
        <input
          id="website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={values.website}
          onChange={(e) => updateField("website", e.target.value)}
        />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label
            htmlFor="full_name"
            className="mb-1.5 block text-sm font-medium text-slate-800"
          >
            Full name <span className="text-red-600" aria-hidden="true">*</span>
          </label>
          <input
            id="full_name"
            name="full_name"
            type="text"
            autoComplete="name"
            required
            disabled={isSubmitting}
            value={values.full_name}
            onChange={(e) => updateField("full_name", e.target.value)}
            aria-invalid={Boolean(fieldErrors.full_name)}
            aria-describedby={fieldErrors.full_name ? "full_name-error" : undefined}
            placeholder="Aarav Sharma"
            className={`block w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
              fieldErrors.full_name
                ? "border-red-400 focus:border-red-500"
                : "border-slate-300 focus:border-accent"
            }`}
          />
          {fieldErrors.full_name && (
            <p id="full_name-error" className="mt-1.5 text-xs text-red-600">
              {fieldErrors.full_name}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="company_name"
            className="mb-1.5 block text-sm font-medium text-slate-800"
          >
            Company name <span className="text-red-600" aria-hidden="true">*</span>
          </label>
          <input
            id="company_name"
            name="company_name"
            type="text"
            autoComplete="organization"
            required
            disabled={isSubmitting}
            value={values.company_name}
            onChange={(e) => updateField("company_name", e.target.value)}
            aria-invalid={Boolean(fieldErrors.company_name)}
            aria-describedby={
              fieldErrors.company_name ? "company_name-error" : undefined
            }
            placeholder="Acme Solutions Pvt Ltd"
            className={`block w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
              fieldErrors.company_name
                ? "border-red-400 focus:border-red-500"
                : "border-slate-300 focus:border-accent"
            }`}
          />
          {fieldErrors.company_name && (
            <p id="company_name-error" className="mt-1.5 text-xs text-red-600">
              {fieldErrors.company_name}
            </p>
          )}
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label
            htmlFor="email"
            className="mb-1.5 block text-sm font-medium text-slate-800"
          >
            Work email <span className="text-red-600" aria-hidden="true">*</span>
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            disabled={isSubmitting}
            value={values.email}
            onChange={(e) => updateField("email", e.target.value)}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? "email-error" : undefined}
            placeholder="aarav@company.in"
            className={`block w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
              fieldErrors.email
                ? "border-red-400 focus:border-red-500"
                : "border-slate-300 focus:border-accent"
            }`}
          />
          {fieldErrors.email && (
            <p id="email-error" className="mt-1.5 text-xs text-red-600">
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="phone"
            className="mb-1.5 block text-sm font-medium text-slate-800"
          >
            Indian mobile number{" "}
            <span className="text-red-600" aria-hidden="true">*</span>
          </label>
          <input
            id="phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            required
            disabled={isSubmitting}
            value={values.phone}
            onChange={(e) => updateField("phone", e.target.value)}
            aria-invalid={Boolean(fieldErrors.phone)}
            aria-describedby={
              fieldErrors.phone ? "phone-error phone-hint" : "phone-hint"
            }
            placeholder="98765 43210"
            className={`block w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
              fieldErrors.phone
                ? "border-red-400 focus:border-red-500"
                : "border-slate-300 focus:border-accent"
            }`}
          />
          <p id="phone-hint" className="mt-1 text-xs text-slate-500">
            10 digits starting with 6–9 (optional +91 or 0 prefix).
          </p>
          {fieldErrors.phone && (
            <p id="phone-error" className="mt-1 text-xs text-red-600">
              {fieldErrors.phone}
            </p>
          )}
        </div>
      </div>

      <div>
        <label
          htmlFor="budget_tier"
          className="mb-1.5 block text-sm font-medium text-slate-800"
        >
          Estimated budget{" "}
          <span className="text-red-600" aria-hidden="true">*</span>
        </label>
        <select
          id="budget_tier"
          name="budget_tier"
          required
          disabled={isSubmitting}
          value={values.budget_tier}
          onChange={(e) => updateField("budget_tier", e.target.value)}
          aria-invalid={Boolean(fieldErrors.budget_tier)}
          aria-describedby={
            fieldErrors.budget_tier ? "budget_tier-error" : undefined
          }
          className={`block w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
            fieldErrors.budget_tier
              ? "border-red-400 focus:border-red-500"
              : "border-slate-300 focus:border-accent"
          } ${!values.budget_tier ? "text-slate-400" : "text-slate-900"}`}
        >
          <option value="" disabled>
            Select a budget range
          </option>
          {BUDGET_TIER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value} className="text-slate-900">
              {opt.label}
            </option>
          ))}
        </select>
        {fieldErrors.budget_tier && (
          <p id="budget_tier-error" className="mt-1.5 text-xs text-red-600">
            {fieldErrors.budget_tier}
          </p>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label
            htmlFor="message"
            className="block text-sm font-medium text-slate-800"
          >
            Enquiry details{" "}
            <span className="text-red-600" aria-hidden="true">*</span>
          </label>
          <span
            className={`text-xs ${
              values.message.length > MAX_MESSAGE_LENGTH
                ? "font-medium text-red-600"
                : "text-slate-500"
            }`}
          >
            {values.message.length.toLocaleString()} /{" "}
            {MAX_MESSAGE_LENGTH.toLocaleString()}
          </span>
        </div>
        <textarea
          id="message"
          name="message"
          rows={4}
          required
          disabled={isSubmitting}
          value={values.message}
          onChange={(e) => updateField("message", e.target.value)}
          aria-invalid={Boolean(fieldErrors.message)}
          aria-describedby={fieldErrors.message ? "message-error" : undefined}
          placeholder="Briefly describe your goals, timeline, and enquiry volume."
          className={`block w-full resize-y rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-slate-50 ${
            fieldErrors.message
              ? "border-red-400 focus:border-red-500"
              : "border-slate-300 focus:border-accent"
          }`}
        />
        {fieldErrors.message && (
          <p id="message-error" className="mt-1.5 text-xs text-red-600">
            {fieldErrors.message}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-500">
          Protected by validation, duplicate detection, and rate limiting.
        </p>
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-navy px-6 text-sm font-medium text-white transition-colors hover:bg-navy-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-70"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Submitting…</span>
            </>
          ) : (
            <>
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>Submit enquiry</span>
            </>
          )}
        </button>
      </div>
    </form>
  );
}
