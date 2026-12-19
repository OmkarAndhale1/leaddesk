import Papa from "papaparse";
import {
  BUDGET_TIER_LABELS,
  LEAD_STATUS_LABELS,
  type Lead,
} from "@/lib/types";

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

/**
 * Neutralizes CSV formula injection for spreadsheet apps (Excel, Google Sheets,
 * LibreOffice) by prefixing values starting with formula-trigger characters
 * (`=`, `+`, `-`, `@`, tab, CR — even after leading spaces) with a single quote.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const str = String(value);
  if (!str) {
    return "";
  }

  // Check both raw start and trimmed start so " =SUM(A1)" is also neutralized.
  if (FORMULA_PREFIX_REGEX.test(str) || FORMULA_PREFIX_REGEX.test(str.trimStart())) {
    return `'${str}`;
  }
  return str;
}

/**
 * Builds a deterministic, date-stamped CSV filename.
 */
export function getCsvExportFilename(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `leaddesk-leads-${year}-${month}-${day}.csv`;
}

/**
 * Serializes filtered leads into an RFC 4180 CSV string using PapaParse.
 * Excludes all internal security metadata (IP hashes, session tokens, secrets).
 */
export function buildLeadsCsv(leads: ReadonlyArray<Lead>): string {
  const rows = leads.map((lead) => ({
    ID: sanitizeCsvCell(lead.id),
    "Full Name": sanitizeCsvCell(lead.full_name),
    Company: sanitizeCsvCell(lead.company_name),
    Email: sanitizeCsvCell(lead.email),
    Phone: sanitizeCsvCell(lead.phone),
    Budget: sanitizeCsvCell(BUDGET_TIER_LABELS[lead.budget_tier] ?? lead.budget_tier),
    Status: sanitizeCsvCell(LEAD_STATUS_LABELS[lead.status] ?? lead.status),
    Submissions: sanitizeCsvCell(lead.submission_count),
    "Latest Message": sanitizeCsvCell(lead.message),
    "First Submitted (UTC)": sanitizeCsvCell(lead.first_submitted_at),
    "Last Submitted (UTC)": sanitizeCsvCell(lead.last_submitted_at),
    "Created (UTC)": sanitizeCsvCell(lead.created_at),
    "Updated (UTC)": sanitizeCsvCell(lead.updated_at),
  }));

  const fields = [
    "ID",
    "Full Name",
    "Company",
    "Email",
    "Phone",
    "Budget",
    "Status",
    "Submissions",
    "Latest Message",
    "First Submitted (UTC)",
    "Last Submitted (UTC)",
    "Created (UTC)",
    "Updated (UTC)",
  ];

  // Use explicit columns so even an empty export produces a clean header row.
  return Papa.unparse(
    {
      fields,
      data: rows.map((row) => fields.map((f) => row[f as keyof typeof row])),
    },
    {
      newline: "\r\n",
      escapeFormulae: false, // Handled explicitly above (including leading-space bypasses).
    }
  );
}
