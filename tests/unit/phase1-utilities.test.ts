import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateOpaqueToken,
  hashPassword,
  isSupportedPasswordHashFormat,
  safeEqualStrings,
  sha256Hex,
  verifyPassword,
} from "@/lib/password";
import {
  leadQuerySchema,
  leadSubmissionSchema,
  normalizeEmail,
  normalizeIndianPhone,
  updateLeadStatusSchema,
  uuidSchema,
} from "@/lib/validation";

describe("password utilities (scrypt & constant-time helpers)", () => {
  it("hashes passwords with colon-delimited format and unique random salts", async () => {
    const h1 = await hashPassword("Str0ng!LeadDesk#2026");
    const h2 = await hashPassword("Str0ng!LeadDesk#2026");

    expect(h1).toMatch(/^scrypt:16384:8:1:[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(h1).not.toContain("$");
    expect(h1).not.toBe(h2);
    expect(isSupportedPasswordHashFormat(h1)).toBe(true);
    expect(await verifyPassword("Str0ng!LeadDesk#2026", h1)).toBe(true);
    expect(await verifyPassword("WrongPassword!2026", h1)).toBe(false);
  });

  it("interoperates with scripts/hash-password.mjs CLI output (colon-delimited)", async () => {
    const scriptPath = path.resolve(process.cwd(), "scripts/hash-password.mjs");
    const cliHash = execFileSync(process.execPath, [scriptPath], {
      input: "CliPass!98765\n",
      encoding: "utf8",
    }).trim();

    expect(cliHash).toMatch(/^scrypt:16384:8:1:[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await verifyPassword("CliPass!98765", cliHash)).toBe(true);
    expect(await verifyPassword("CliPass!98764", cliHash)).toBe(false);
  });

  it("safely verifies legacy $-delimited scrypt hashes for backward compatibility", async () => {
    const modernHash = await hashPassword("LegacyCompat!2026");
    const legacyHash = modernHash.replaceAll(":", "$");

    expect(isSupportedPasswordHashFormat(legacyHash)).toBe(true);
    expect(await verifyPassword("LegacyCompat!2026", legacyHash)).toBe(true);
    expect(await verifyPassword("WrongLegacy!2026", legacyHash)).toBe(false);
  });

  it("rejects malformed hashes, mixed delimiters, and parameters above safe scrypt bounds (F6)", async () => {
    const salt = "0123456789abcdef0123456789abcdef";
    const key = "ab".repeat(64);

    // Unsupported scheme & env-expanded corruption
    expect(isSupportedPasswordHashFormat("scrypt6384")).toBe(false);
    expect(await verifyPassword("pw", "scrypt6384")).toBe(false);
    expect(await verifyPassword("pw", `bcrypt:10:${salt}:${key}`)).toBe(false);
    // Mixed delimiters must fail
    expect(await verifyPassword("pw", `scrypt:16384$8:1:${salt}:${key}`)).toBe(false);
    expect(await verifyPassword("pw", `scrypt$16384:8$1$${salt}$${key}`)).toBe(false);
    // Non-numeric / negative cost fields
    expect(await verifyPassword("pw", `scrypt:16384.0:8:1:${salt}:${key}`)).toBe(false);
    expect(await verifyPassword("pw", `scrypt:-16384:8:1:${salt}:${key}`)).toBe(false);
    // N > MAX_N (65536) on both new and legacy formats
    expect(await verifyPassword("pw", `scrypt:131072:8:1:${salt}:${key}`)).toBe(false);
    expect(await verifyPassword("pw", `scrypt$131072$8$1$${salt}$${key}`)).toBe(false);
    // r > MAX_R (8)
    expect(await verifyPassword("pw", `scrypt:16384:16:1:${salt}:${key}`)).toBe(false);
    // p > MAX_P (1)
    expect(await verifyPassword("pw", `scrypt:16384:8:2:${salt}:${key}`)).toBe(false);
    // Non-power-of-two N
    expect(await verifyPassword("pw", `scrypt:12000:8:1:${salt}:${key}`)).toBe(false);
    // Empty password
    expect(await verifyPassword("", `scrypt:16384:8:1:${salt}:${key}`)).toBe(false);
  });

  it("generates opaque tokens, sha256 hex hashes, and compares strings safely", () => {
    const t1 = generateOpaqueToken(32);
    const t2 = generateOpaqueToken(32);
    expect(t1.length).toBeGreaterThanOrEqual(43);
    expect(t1).not.toBe(t2);

    const digest = sha256Hex("leaddesk-session");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(safeEqualStrings("abc-123", "abc-123")).toBe(true);
    expect(safeEqualStrings("abc-123", "abc-12")).toBe(false);
    expect(safeEqualStrings("abc-123", "xyz-123")).toBe(false);
  });
});

describe("validation schemas (Zod v4)", () => {
  it("normalizes Indian mobile numbers and email casing", () => {
    expect(normalizeIndianPhone("+91 98765-43210")).toBe("9876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("9876543210");
    expect(normalizeIndianPhone("919876543210")).toBe("9876543210");
    expect(normalizeEmail("  Alice@Example.COM ")).toBe("alice@example.com");
  });

  it("accepts a valid enquiry submission and defaults honeypot to empty", () => {
    const parsed = leadSubmissionSchema.safeParse({
      full_name: "  Aarav Sharma ",
      email: "  Aarav@Acme.IN ",
      phone: "+91 98765 43210",
      company_name: "Acme Solutions",
      budget_tier: "2l_to_5l",
      message: "Looking for CRM automation for our sales team.",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.full_name).toBe("Aarav Sharma");
      expect(parsed.data.phone).toBe("9876543210");
      expect(parsed.data.website).toBe("");
    }
  });

  it("rejects invalid emails, non-Indian phones, and invalid budgets", () => {
    expect(
      leadSubmissionSchema.safeParse({
        full_name: "Aarav Sharma",
        email: "not-an-email",
        phone: "9876543210",
        company_name: "Acme",
        budget_tier: "under_50k",
        message: "Hello",
      }).success
    ).toBe(false);

    // Starts with 5 (invalid Indian mobile)
    expect(
      leadSubmissionSchema.safeParse({
        full_name: "Aarav Sharma",
        email: "aarav@acme.in",
        phone: "5876543210",
        company_name: "Acme",
        budget_tier: "under_50k",
        message: "Hello",
      }).success
    ).toBe(false);

    // Too short
    expect(
      leadSubmissionSchema.safeParse({
        full_name: "Aarav Sharma",
        email: "aarav@acme.in",
        phone: "987654321",
        company_name: "Acme",
        budget_tier: "under_50k",
        message: "Hello",
      }).success
    ).toBe(false);

    // Invalid budget enum
    expect(
      leadSubmissionSchema.safeParse({
        full_name: "Aarav Sharma",
        email: "aarav@acme.in",
        phone: "9876543210",
        company_name: "Acme",
        budget_tier: "free",
        message: "Hello",
      }).success
    ).toBe(false);
  });

  it("validates admin status updates, list queries, and UUIDs", () => {
    expect(
      updateLeadStatusSchema.safeParse({ status: "qualified", note: "Budget confirmed" }).success
    ).toBe(true);
    expect(updateLeadStatusSchema.safeParse({ status: "archived" }).success).toBe(false);

    const query = leadQuerySchema.parse({ page: "2", page_size: "25", budget: "above_10l" });
    expect(query.page).toBe(2);
    expect(query.page_size).toBe(25);
    expect(query.budget).toBe("above_10l");

    expect(uuidSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success).toBe(true);
    expect(uuidSchema.safeParse("not-a-uuid").success).toBe(false);
  });
});
