import { z } from "zod";
import { BUDGET_TIERS, LEAD_STATUSES } from "@/lib/types";

/**
 * Indian mobile regex: exactly 10 digits starting with 6, 7, 8, or 9.
 */
export const INDIAN_MOBILE_REGEX = /^[6-9][0-9]{9}$/;

/**
 * Normalizes user-entered phone input into a 10-digit Indian mobile string
 * when possible (strips spaces, dashes, parentheses, and a single leading
 * +91 / 91 / 0 country or trunk prefix).
 */
export function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");

  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Normalizes an email address for case-insensitive comparison.
 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Public enquiry form validation schema (Zod v4).
 * Shared by both browser-side validation and independent server-side checks.
 * Includes an optional honeypot field (`website`) that must remain empty.
 */
export const leadSubmissionSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(2, "Please enter your full name (at least 2 characters).")
    .max(120, "Full name must be 120 characters or fewer."),
  email: z
    .string()
    .trim()
    .max(254, "Email address is too long.")
    .pipe(z.email("Please enter a valid email address.")),
  phone: z
    .string()
    .trim()
    .transform(normalizeIndianPhone)
    .refine(
      (val) => INDIAN_MOBILE_REGEX.test(val),
      "Enter a valid 10-digit Indian mobile number starting with 6–9."
    ),
  company_name: z
    .string()
    .trim()
    .min(1, "Please enter your company name.")
    .max(160, "Company name must be 160 characters or fewer."),
  budget_tier: z.enum(BUDGET_TIERS, {
    error: "Please select an estimated budget range.",
  }),
  message: z
    .string()
    .trim()
    .min(1, "Please tell us a little about your enquiry.")
    .max(4000, "Message must be 4,000 characters or fewer."),
  // Honeypot trap: real users leave this empty; bots tend to fill it.
  website: z.string().optional().default(""),
});

export type LeadSubmissionInput = z.input<typeof leadSubmissionSchema>;
export type LeadSubmissionData = z.output<typeof leadSubmissionSchema>;

/**
 * Admin login request validation schema.
 */
export const adminLoginSchema = z.object({
  password: z
    .string()
    .min(1, "Password is required.")
    .max(256, "Password is too long."),
});

export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

/**
 * Admin lead status change validation schema.
 */
export const updateLeadStatusSchema = z.object({
  status: z.enum(LEAD_STATUSES, {
    error: "Please select a valid lead status.",
  }),
  note: z
    .string()
    .trim()
    .max(1000, "Note must be 1,000 characters or fewer.")
    .optional(),
});

export type UpdateLeadStatusInput = z.infer<typeof updateLeadStatusSchema>;

/**
 * Query parameter validation for listing/searching/filtering/exporting leads.
 */
export const leadQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(""),
  budget: z.enum(BUDGET_TIERS).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  page_size: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export type LeadQueryParams = z.infer<typeof leadQuerySchema>;

/**
 * UUID path-parameter validation helper.
 */
export const uuidSchema = z.uuid("Invalid identifier format.");
