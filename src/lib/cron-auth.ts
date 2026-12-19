import { safeEqualStrings } from "@/lib/password";

export const CRON_SECRET_HEADER_NAME = "x-cron-secret";
export const CRON_SECRET_MIN_LENGTH_PROD = 16;

export type CronAuthResult =
  | { authorized: true }
  | {
      authorized: false;
      status: 401 | 500;
      body: { error: string; code: string };
    };

/**
 * Extracts a cron secret from either `x-cron-secret` or `Authorization: Bearer`.
 */
export function extractCronSecretFromHeaders(headers: Headers): string | null {
  const directHeader = headers.get(CRON_SECRET_HEADER_NAME)?.trim();
  if (directHeader) {
    return directHeader;
  }

  const authHeader = headers.get("authorization")?.trim();
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  return null;
}

/**
 * Verifies the request carries a valid `CRON_SECRET` using constant-time
 * comparison. Fails closed when `CRON_SECRET` is not configured.
 */
export function verifyCronRequest(
  headers: Headers,
  secretOverride?: string,
  nodeEnvOverride?: string
): CronAuthResult {
  const env = nodeEnvOverride ?? process.env.NODE_ENV;
  const expected = (secretOverride ?? process.env.CRON_SECRET)?.trim();
  if (!expected || expected.startsWith("YOUR_") || expected.startsWith("PASTE_")) {
    console.error("[cron-auth] CRON_SECRET is missing or placeholder");
    return {
      authorized: false,
      status: 500,
      body: {
        error: "Cron endpoint is temporarily unavailable.",
        code: "server_config_error",
      },
    };
  }

  if (env === "production" && expected.length < CRON_SECRET_MIN_LENGTH_PROD) {
    console.error("[cron-auth] CRON_SECRET does not meet minimum length in production");
    return {
      authorized: false,
      status: 500,
      body: {
        error: "Cron endpoint is temporarily unavailable.",
        code: "server_config_error",
      },
    };
  }

  const provided = extractCronSecretFromHeaders(headers);
  if (!provided || !safeEqualStrings(provided, expected)) {
    return {
      authorized: false,
      status: 401,
      body: {
        error: "Unauthorized.",
        code: "unauthorized",
      },
    };
  }

  return { authorized: true };
}
