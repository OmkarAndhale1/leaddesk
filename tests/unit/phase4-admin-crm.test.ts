import { describe, expect, it, vi } from "vitest";
import {
  fetchAllFilteredLeadsForExport,
  parseLeadQueryFromUrl,
  PUBLIC_LEAD_COLUMNS,
  PUBLIC_MESSAGE_COLUMNS,
  sanitizePostgrestSearchTerm,
} from "@/lib/admin-leads";
import {
  buildLeadsCsv,
  getCsvExportFilename,
  sanitizeCsvCell,
} from "@/lib/csv";
import type { Lead } from "@/lib/types";

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    full_name: "Aarav Sharma",
    email: "aarav@acme.in",
    email_normalized: "aarav@acme.in",
    phone: "9876543210",
    company_name: "Acme Solutions",
    budget_tier: "2l_to_5l",
    message: "Looking for CRM automation.",
    status: "new",
    submission_count: 1,
    qualification_count: 0,
    first_submitted_at: "2026-12-19T10:00:00.000Z",
    last_submitted_at: "2026-12-19T10:00:00.000Z",
    created_at: "2026-12-19T10:00:00.000Z",
    updated_at: "2026-12-19T10:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 4: CSV export & formula injection protection", () => {
  it("neutralizes values starting with =, +, -, @, tab, CR, or leading space before formula", () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeCsvCell("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvCell("-2+3")).toBe("'-2+3");
    expect(sanitizeCsvCell("@SUM(A1:A10)")).toBe("'@SUM(A1:A10)");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toBe("'\r=1+1");
    expect(sanitizeCsvCell("  =SUM(A1)")).toBe("'  =SUM(A1)");
    expect(sanitizeCsvCell("Normal Company Pvt Ltd")).toBe("Normal Company Pvt Ltd");
    expect(sanitizeCsvCell(null)).toBe("");
    expect(sanitizeCsvCell(undefined)).toBe("");
  });

  it("produces valid RFC 4180 CSV with header row, proper quoting, and no internal fields", () => {
    const csv = buildLeadsCsv([
      makeLead({
        full_name: '=HYPERLINK("https://evil.example","Click")',
        company_name: 'Acme, "India" Ltd',
        message: "Line 1\nLine 2",
      }),
    ]);

    expect(csv.startsWith("ID,Full Name,Company,Email,Phone,Budget,Status")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain('"Acme, ""India"" Ltd"');
    expect(csv).toContain('"Line 1\nLine 2"');
    expect(csv).not.toContain("source_ip_hash");
    expect(csv).not.toContain("csrf_token");
    expect(csv).not.toContain("token_hash");
  });

  it("outputs header row when exporting zero matching leads", () => {
    const emptyCsv = buildLeadsCsv([]);
    expect(emptyCsv).toBe(
      "ID,Full Name,Company,Email,Phone,Budget,Status,Submissions,Latest Message,First Submitted (UTC),Last Submitted (UTC),Created (UTC),Updated (UTC)\r\n"
    );
  });

  it("generates date-stamped export filenames", () => {
    const filename = getCsvExportFilename(new Date("2026-12-19T14:30:00.000Z"));
    expect(filename).toBe("leaddesk-leads-2026-12-19.csv");
  });
});

describe("Phase 4: search sanitization, query validation & full export batching", () => {
  it("strips PostgREST filter-injection syntax and escapes LIKE wildcards", () => {
    expect(sanitizePostgrestSearchTerm("alice,status.eq.qualified")).toBe(
      "alicestatus.eq.qualified"
    );
    expect(sanitizePostgrestSearchTerm("a(b)c\"'\\*")).toBe("abc");
    expect(sanitizePostgrestSearchTerm("100%_test")).toBe("100\\%\\_test");
    expect(sanitizePostgrestSearchTerm("x".repeat(200)).length).toBe(100);
  });

  it("omits source_ip_hash from column projections sent to the browser", () => {
    expect(PUBLIC_LEAD_COLUMNS).not.toContain("source_ip_hash");
    expect(PUBLIC_MESSAGE_COLUMNS).not.toContain("source_ip_hash");
  });

  it("parses combined search, budget, status, and pagination query params", () => {
    const ok = parseLeadQueryFromUrl(
      new URL(
        "http://localhost/api/admin/leads?search=Priya&budget=5l_to_10l&status=qualified&page=2&page_size=50"
      )
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.filters).toEqual({
        search: "Priya",
        budget: "5l_to_10l",
        status: "qualified",
        page: 2,
        page_size: 50,
      });
    }

    const emptyFilters = parseLeadQueryFromUrl(
      new URL("http://localhost/api/admin/leads?budget=&status=&search=")
    );
    expect(emptyFilters.ok).toBe(true);
    if (emptyFilters.ok) {
      expect(emptyFilters.filters.budget).toBeUndefined();
      expect(emptyFilters.filters.status).toBeUndefined();
    }

    const badStatus = parseLeadQueryFromUrl(
      new URL("http://localhost/api/admin/leads?status=hacked")
    );
    expect(badStatus.ok).toBe(false);

    const badBudget = parseLeadQueryFromUrl(
      new URL("http://localhost/api/admin/leads?budget=free")
    );
    expect(badBudget.ok).toBe(false);

    const badPageSize = parseLeadQueryFromUrl(
      new URL("http://localhost/api/admin/leads?page_size=500")
    );
    expect(badPageSize.ok).toBe(false);
  });

  it("fetches ALL matching rows across multiple batches for CSV export", async () => {
    const allRows = Array.from({ length: 5 }, (_, idx) =>
      makeLead({ id: `lead-${idx + 1}`, full_name: `Lead ${idx + 1}` })
    );
    const fetchBatch = vi.fn(async (from: number, to: number) =>
      allRows.slice(from, to + 1)
    );

    const result = await fetchAllFilteredLeadsForExport(fetchBatch, {
      batchSize: 2,
      maxRows: 100,
    });

    expect(result.leads.length).toBe(5);
    expect(result.truncated).toBe(false);
    expect(fetchBatch).toHaveBeenCalledTimes(3);
  });

  it("reports truncated accurately at the exact 50,000-row boundary (S7)", async () => {
    const exactMax = 50_000;
    const baseLead = makeLead();
    const makeSlice = (total: number) =>
      vi.fn(async (from: number, to: number) => {
        if (from >= total) return [];
        const end = Math.min(to + 1, total);
        return Array.from({ length: end - from }, () => baseLead);
      });

    // Exactly 50,000 rows -> NOT truncated
    const exactResult = await fetchAllFilteredLeadsForExport(
      makeSlice(exactMax),
      { batchSize: 10_000, maxRows: exactMax }
    );
    expect(exactResult.leads.length).toBe(exactMax);
    expect(exactResult.truncated).toBe(false);

    // 50,001 rows -> truncated at 50,000 rows
    const overResult = await fetchAllFilteredLeadsForExport(
      makeSlice(exactMax + 1),
      { batchSize: 10_000, maxRows: exactMax }
    );
    expect(overResult.leads.length).toBe(exactMax);
    expect(overResult.truncated).toBe(true);
  });
});
