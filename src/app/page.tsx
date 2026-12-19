import {
  ArrowRight,
  Clock,
  GitMerge,
  History,
  Layers,
  ShieldCheck,
  Webhook,
} from "lucide-react";
import { EnquiryForm } from "@/components/enquiry-form";
import { SiteHeader } from "@/components/site-header";

const CAPABILITIES = [
  {
    icon: ShieldCheck,
    title: "Validated & spam-protected intake",
    description:
      "Every submission passes shared client and server validation, Indian mobile normalization, honeypot screening, and sliding-window IP rate limiting.",
  },
  {
    icon: GitMerge,
    title: "24-hour smart deduplication",
    description:
      "Repeat enquiries matching email or phone within 24 hours append cleanly to the existing lead without losing earlier messages or overwriting original contact fields.",
  },
  {
    icon: History,
    title: "Complete audit history",
    description:
      "Status changes and enquiry messages are persisted in append-only tables with accurate timestamps and conflict flagging when identifiers cross separate leads.",
  },
  {
    icon: Webhook,
    title: "Reliable qualification handoff",
    description:
      "Qualified lead events are written inside the same database transaction via an outbox pattern so downstream integrations never silently drop leads.",
  },
];

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Submit your enquiry",
    description:
      "Share your contact details, budget tier, and project scope through the form below.",
  },
  {
    step: "02",
    title: "Validate & organize",
    description:
      "LeadDesk normalizes phone and email fields, checks for recent duplicates, and preserves your full message history.",
  },
  {
    step: "03",
    title: "Review & follow up",
    description:
      "Your team tracks status changes from New to Qualified with every update recorded chronologically.",
  },
];

export default function HomePage() {
  return (
    <div className="flex min-h-full flex-col bg-background">
      <SiteHeader />

      <main className="flex-1">
        {/* Hero */}
        <section className="border-b border-slate-200 bg-white">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8 lg:py-24">
            <div className="max-w-3xl">
              <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-navy">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                Lead management &amp; enquiry automation
              </p>
              <h1 className="text-4xl font-semibold tracking-tight text-navy sm:text-5xl sm:leading-[1.12]">
                Capture every business enquiry without duplicates or lost context.
              </h1>
              <p className="mt-5 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg sm:leading-8">
                LeadDesk gives growing teams a structured intake workflow with
                strict validation, atomic 24-hour deduplication, timestamped
                status history, and reliable qualification handoffs.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <a
                  href="#enquiry"
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-navy px-6 text-sm font-medium text-white transition-colors hover:bg-navy-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                >
                  <span>Submit an enquiry</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                <a
                  href="#capabilities"
                  className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-6 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                >
                  Explore capabilities
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities */}
        <section
          id="capabilities"
          className="border-b border-slate-200 bg-background py-16 sm:py-20"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-navy sm:text-3xl">
                Built for dependable enquiry operations
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base">
                Core engineering guarantees designed into the database and API
                layer rather than patched on in the browser.
              </p>
            </div>

            <div className="mt-10 grid gap-5 sm:grid-cols-2">
              {CAPABILITIES.map((item) => {
                const Icon = item.icon;
                return (
                  <article
                    key={item.title}
                    className="rounded-xl border border-slate-200 bg-white p-6"
                  >
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-navy">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <h3 className="mt-4 text-base font-semibold text-navy">
                      {item.title}
                    </h3>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {item.description}
                    </p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* How it works */}
        <section
          id="how-it-works"
          className="border-b border-slate-200 bg-white py-16 sm:py-20"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-navy sm:text-3xl">
                How enquiries move through LeadDesk
              </h2>
            </div>

            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {WORKFLOW_STEPS.map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-6"
                >
                  <span className="font-mono text-xs font-semibold tracking-wider text-accent">
                    STEP {item.step}
                  </span>
                  <h3 className="mt-2 text-base font-semibold text-navy">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-slate-600">
                    {item.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Enquiry Form Section */}
        <section id="enquiry" className="bg-background py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-8 lg:grid-cols-12 lg:items-start">
              <aside className="rounded-2xl bg-navy p-7 text-white sm:p-8 lg:col-span-4">
                <h2 className="text-2xl font-semibold tracking-tight">
                  Start a conversation
                </h2>
                <p className="mt-3 text-sm leading-6 text-slate-300">
                  Tell us about your project requirements and estimated budget.
                  Every submission is stored securely and preserved in your
                  enquiry history.
                </p>

                <ul className="mt-8 space-y-4 border-t border-white/15 pt-6 text-sm text-slate-200">
                  <li className="flex items-start gap-3">
                    <Clock
                      className="mt-0.5 h-4 w-4 shrink-0 text-slate-300"
                      aria-hidden="true"
                    />
                    <span>
                      Follow-up messages within 24 hours attach to your existing
                      enquiry automatically.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <ShieldCheck
                      className="mt-0.5 h-4 w-4 shrink-0 text-slate-300"
                      aria-hidden="true"
                    />
                    <span>
                      Client IP addresses are normalized and HMAC-hashed before
                      storage or rate limiting.
                    </span>
                  </li>
                </ul>
              </aside>

              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8 lg:col-span-8">
                <div className="mb-6">
                  <h3 className="text-xl font-semibold text-navy">
                    Business enquiry form
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    Fields marked with <span className="text-red-600">*</span> are
                    required.
                  </p>
                </div>
                <EnquiryForm />
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-slate-600 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex items-center gap-2 text-navy">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-navy text-white">
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span className="font-semibold tracking-tight">LeadDesk</span>
          </div>
          <p className="text-xs text-slate-500">
            &copy; 2026 LeadDesk. Built as a structured lead management and
            enquiry automation platform.
          </p>
        </div>
      </footer>
    </div>
  );
}
