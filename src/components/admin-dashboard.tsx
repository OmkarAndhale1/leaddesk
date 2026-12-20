"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Inbox,
  Layers,
  Loader2,
  Menu,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { AdminLogoutButton } from "@/components/admin-logout-button";
import { LeadDetailDrawer } from "@/components/lead-detail-drawer";
import { StatusBadge } from "@/components/status-badge";
import {
  BUDGET_TIER_LABELS,
  BUDGET_TIER_OPTIONS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type BudgetTier,
  type Lead,
  type LeadStats,
  type LeadStatus,
  type PaginatedLeadsResponse,
} from "@/lib/types";

interface AdminDashboardProps {
  csrfToken: string;
  sessionExpiresAt: string;
}

const EMPTY_STATS: LeadStats = {
  total: 0,
  new: 0,
  contacted: 0,
  qualified: 0,
  lost: 0,
};

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

export function AdminDashboard({
  csrfToken,
  sessionExpiresAt,
}: AdminDashboardProps) {
  const router = useRouter();

  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [budgetFilter, setBudgetFilter] = useState<BudgetTier | "">("");
  const [statusFilter, setStatusFilter] = useState<LeadStatus | "">("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [stats, setStats] = useState<LeadStats>(EMPTY_STATS);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [loadedKey, setLoadedKey] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<string | null>(null);

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const requestKey = `${debouncedSearch}|${budgetFilter}|${statusFilter}|${page}|${pageSize}|${refreshTick}`;
  const loading = loadedKey !== requestKey;

  const handleUnauthorized = useCallback(() => {
    router.replace("/admin/login");
    router.refresh();
  }, [router]);

  // Debounce search input so typing doesn't spam API queries.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedSearch) return;
    const timer = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedSearch]);

  useEffect(() => {
    const controller = new AbortController();
    const currentKey = requestKey;

    const params = new URLSearchParams();
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (budgetFilter) params.set("budget", budgetFilter);
    if (statusFilter) params.set("status", statusFilter);
    params.set("page", String(page));
    params.set("page_size", String(pageSize));

    fetch(`/api/admin/leads?${params.toString()}`, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        const data = (await res.json().catch(() => ({}))) as
          | PaginatedLeadsResponse
          | { error?: string };
        if (!res.ok) {
          throw new Error(
            (data as { error?: string }).error ?? "Unable to load leads."
          );
        }
        const typed = data as PaginatedLeadsResponse;
        setLeads(typed.items);
        setStats(typed.stats);
        setTotal(typed.total);
        setTotalPages(typed.total_pages);
        setError(null);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load leads right now. Please try again."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedKey(currentKey);
        }
      });

    return () => controller.abort();
  }, [
    requestKey,
    debouncedSearch,
    budgetFilter,
    statusFilter,
    page,
    pageSize,
    handleUnauthorized,
  ]);

  const hasActiveFilters = Boolean(
    searchInput.trim() || budgetFilter || statusFilter
  );

  function clearFilters() {
    setSearchInput("");
    setDebouncedSearch("");
    setBudgetFilter("");
    setStatusFilter("");
    setPage(1);
  }

  async function handleExportCsv() {
    setExporting(true);
    setExportError(null);
    setExportWarning(null);

    try {
      const params = new URLSearchParams();
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (budgetFilter) params.set("budget", budgetFilter);
      if (statusFilter) params.set("status", statusFilter);

      const response = await fetch(`/api/admin/leads/export?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setExportError(data.error ?? "Unable to export CSV right now.");
        return;
      }

      const truncated = response.headers.get("X-Export-Truncated") === "true";
      const exportedCount = response.headers.get("X-Export-Row-Count");
      if (truncated) {
        setExportWarning(
          `Export was capped at ${exportedCount ? Number(exportedCount).toLocaleString("en-IN") : "50,000"} rows. Narrow your search or filters to export remaining leads.`
        );
      }

      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? "leaddesk-leads.csv";

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError("Network error while exporting CSV. Please try again.");
    } finally {
      setExporting(false);
    }
  }

  const statCards: Array<{
    key: LeadStatus | "all";
    label: string;
    value: number;
    accent: string;
  }> = [
    { key: "all", label: "Total leads", value: stats.total, accent: "text-navy" },
    { key: "new", label: "New", value: stats.new, accent: "text-blue-700" },
    {
      key: "contacted",
      label: "Contacted",
      value: stats.contacted,
      accent: "text-amber-700",
    },
    {
      key: "qualified",
      label: "Qualified",
      value: stats.qualified,
      accent: "text-emerald-700",
    },
    { key: "lost", label: "Lost", value: stats.lost, accent: "text-slate-600" },
  ];

  const startRow = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(total, page * pageSize);

  return (
    <div className="flex min-h-screen bg-background">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Deep Navy Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-navy text-white transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
          <Link href="/admin" className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white">
              <Layers className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-base font-semibold tracking-tight">
              LeadDesk
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="rounded-md p-1 text-slate-300 hover:bg-white/10 hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Admin navigation" className="flex-1 space-y-1 px-3 py-4">
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-lg bg-white/10 px-3 py-2 text-sm font-medium text-white"
          >
            <Users className="h-4 w-4" aria-hidden="true" />
            <span>Leads</span>
          </button>
          <Link
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <span>Public site</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </nav>

        <div className="border-t border-white/10 p-4 space-y-3">
          <div className="text-[11px] leading-4 text-slate-400">
            <p className="font-medium text-slate-200">Administrator</p>
            <p className="mt-0.5">
              Session valid until{" "}
              {new Intl.DateTimeFormat("en-IN", {
                dateStyle: "short",
                timeStyle: "short",
                timeZone: "Asia/Kolkata",
              }).format(new Date(sessionExpiresAt))}{" "}
              IST
            </p>
          </div>
          <div className="[&_button]:w-full [&_button]:border-white/20 [&_button]:bg-white/10 [&_button]:text-white [&_button:hover]:bg-white/20">
            <AdminLogoutButton csrfToken={csrfToken} />
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation sidebar"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-navy">
                Leads
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exporting}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-navy px-3.5 text-sm font-medium text-white transition-colors hover:bg-navy-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:opacity-70"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Export CSV</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 space-y-6 px-4 py-6 sm:px-6 lg:px-8">
          {exportWarning && (
            <div
              role="status"
              className="flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              <span className="inline-flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                {exportWarning}
              </span>
              <button
                type="button"
                onClick={() => setExportWarning(null)}
                aria-label="Dismiss warning"
                className="text-amber-700 hover:text-amber-950"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {exportError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <span className="inline-flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                {exportError}
              </span>
              <button
                type="button"
                onClick={() => setExportError(null)}
                aria-label="Dismiss error"
                className="text-red-700 hover:text-red-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* KPI Summary Cards */}
          <section
            aria-label="Lead status summary"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
          >
            {statCards.map((card) => {
              const isSelected =
                (card.key === "all" && statusFilter === "") ||
                statusFilter === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => {
                    setStatusFilter(card.key === "all" ? "" : card.key);
                    setPage(1);
                  }}
                  className={`rounded-xl border bg-white p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    isSelected
                      ? "border-navy ring-1 ring-navy/15"
                      : "border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <p className="text-xs font-medium text-slate-500">
                    {card.label}
                  </p>
                  <p
                    className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-nums ${card.accent}`}
                  >
                    {card.value.toLocaleString("en-IN")}
                  </p>
                </button>
              );
            })}
          </section>

          {/* Search & Filters */}
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="grid gap-3 md:grid-cols-12 md:items-center">
              <div className="relative md:col-span-5">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search leads by name, email, or phone"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search by name, email, or phone…"
                  className="block w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                />
              </div>

              <div className="md:col-span-3">
                <select
                  aria-label="Filter by budget"
                  value={budgetFilter}
                  onChange={(e) => {
                    setBudgetFilter(e.target.value as BudgetTier | "");
                    setPage(1);
                  }}
                  className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                >
                  <option value="">All budgets</option>
                  {BUDGET_TIER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <select
                  aria-label="Filter by status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as LeadStatus | "");
                    setPage(1);
                  }}
                  className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                >
                  <option value="">All statuses</option>
                  {LEAD_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {LEAD_STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end md:col-span-2">
                <button
                  type="button"
                  onClick={clearFilters}
                  disabled={!hasActiveFilters}
                  className="inline-flex h-9 w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 md:w-auto"
                >
                  Clear filters
                </button>
              </div>
            </div>
          </section>

          {/* Leads Table Card */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            {error && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-5 py-3 text-sm text-red-800"
              >
                <span className="inline-flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                  {error}
                </span>
                <button
                  type="button"
                  onClick={() => setRefreshTick((t) => t + 1)}
                  className="font-medium underline hover:text-red-950"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3">Lead</th>
                    <th scope="col" className="px-4 py-3">Company</th>
                    <th scope="col" className="px-4 py-3">Phone</th>
                    <th scope="col" className="px-4 py-3">Budget</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3">Created</th>
                    <th scope="col" className="px-4 py-3">Updated</th>
                    <th scope="col" className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {loading &&
                    Array.from({ length: 5 }).map((_, idx) => (
                      <tr key={idx} className="animate-pulse">
                        {Array.from({ length: 8 }).map((__, colIdx) => (
                          <td key={colIdx} className="px-4 py-4">
                            <div className="h-4 rounded bg-slate-100" />
                          </td>
                        ))}
                      </tr>
                    ))}

                  {!loading && leads.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-6 py-16 text-center">
                        <Inbox
                          className="mx-auto h-8 w-8 text-slate-300"
                          aria-hidden="true"
                        />
                        <p className="mt-3 text-sm font-medium text-navy">
                          {hasActiveFilters
                            ? "No leads match your current filters"
                            : "No leads received yet"}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {hasActiveFilters
                            ? "Try adjusting your search or clearing the active filters."
                            : "Enquiries submitted on the public LeadDesk form will appear here."}
                        </p>
                        {hasActiveFilters && (
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="mt-4 inline-flex h-8 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Clear filters
                          </button>
                        )}
                      </td>
                    </tr>
                  )}

                  {!loading &&
                    leads.map((lead) => (
                      <tr
                        key={lead.id}
                        className="transition-colors hover:bg-slate-50/80"
                      >
                        <td className="px-5 py-3.5">
                          <div className="font-medium text-navy">
                            {lead.full_name}
                          </div>
                          <div className="text-xs text-slate-500">
                            {lead.email}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-slate-700">
                          {lead.company_name}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {lead.phone}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-700 whitespace-nowrap">
                          {BUDGET_TIER_LABELS[lead.budget_tier] ??
                            lead.budget_tier}
                        </td>
                        <td className="px-4 py-3.5">
                          <StatusBadge status={lead.status} />
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-600 whitespace-nowrap">
                          {formatDate(lead.created_at)}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-600 whitespace-nowrap">
                          {formatDate(lead.updated_at)}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedLeadId(lead.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-navy transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>View</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="divide-y divide-slate-100 md:hidden">
              {loading && (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Loading leads…</span>
                </div>
              )}

              {!loading && leads.length === 0 && (
                <div className="px-5 py-12 text-center">
                  <Inbox
                    className="mx-auto h-7 w-7 text-slate-300"
                    aria-hidden="true"
                  />
                  <p className="mt-2 text-sm font-medium text-navy">
                    {hasActiveFilters
                      ? "No matching leads"
                      : "No leads received yet"}
                  </p>
                </div>
              )}

              {!loading &&
                leads.map((lead) => (
                  <article key={lead.id} className="space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-navy">
                          {lead.full_name}
                        </h3>
                        <p className="truncate text-xs text-slate-500">
                          {lead.company_name}
                        </p>
                      </div>
                      <StatusBadge status={lead.status} />
                    </div>
                    <div className="text-xs text-slate-600 space-y-0.5">
                      <p className="truncate">{lead.email}</p>
                      <p className="font-mono">+91 {lead.phone}</p>
                      <p>
                        {BUDGET_TIER_LABELS[lead.budget_tier] ??
                          lead.budget_tier}{" "}
                        · Updated {formatDate(lead.updated_at)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedLeadId(lead.id)}
                      className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>View details</span>
                    </button>
                  </article>
                ))}
            </div>

            {/* Pagination Bar */}
            <div className="flex flex-col gap-3 border-t border-slate-200 bg-slate-50/70 px-4 py-3 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Showing <strong className="text-slate-900">{startRow}</strong>
                  –<strong className="text-slate-900">{endRow}</strong> of{" "}
                  <strong className="text-slate-900">{total}</strong>{" "}
                  {total === 1 ? "lead" : "leads"}
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Per page</span>
                  <select
                    aria-label="Leads per page"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-accent focus:outline-none"
                  >
                    <option value={10}>10</option>
                    <option value={20}>20</option>
                    <option value={50}>50</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2">
                <span className="text-slate-500">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1 || loading}
                  aria-label="Previous page"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || loading}
                  aria-label="Next page"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>

      {/* Lead Details Slide-over */}
      <LeadDetailDrawer
        leadId={selectedLeadId}
        csrfToken={csrfToken}
        onClose={() => setSelectedLeadId(null)}
        onSelectLead={(id) => setSelectedLeadId(id)}
        onStatusUpdated={() => setRefreshTick((t) => t + 1)}
        onUnauthorized={handleUnauthorized}
      />
    </div>
  );
}
