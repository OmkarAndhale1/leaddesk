import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Custom error thrown when required server-side environment configuration is
 * missing or still holds a placeholder value. Never includes secret values.
 */
export class ServerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerConfigError";
  }
}

let cachedClient: SupabaseClient | null = null;

function isUnsetOrPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("YOUR_") ||
    trimmed.startsWith("PASTE_")
  );
}

/**
 * Validates `SUPABASE_URL`, requiring HTTPS in production except for exact
 * `localhost` or `127.0.0.1` local development targets.
 */
export function validateSupabaseAdminUrl(
  rawUrl: string | undefined,
  nodeEnvOverride?: string
): URL {
  if (isUnsetOrPlaceholder(rawUrl)) {
    throw new ServerConfigError("Server database configuration is incomplete.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl!.trim());
  } catch {
    throw new ServerConfigError("SUPABASE_URL is not a valid URL.");
  }

  const env = nodeEnvOverride ?? process.env.NODE_ENV;
  const hostname = parsedUrl.hostname.toLowerCase();
  const isLocalHost = hostname === "localhost" || hostname === "127.0.0.1";

  if (env === "production") {
    if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && isLocalHost)) {
      throw new ServerConfigError(
        "SUPABASE_URL must use HTTPS in production."
      );
    }
  } else if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new ServerConfigError("SUPABASE_URL must use http or https.");
  }

  return parsedUrl;
}

/**
 * Returns a server-only Supabase client authenticated with the service_role /
 * secret key. Because all LeadDesk tables use deny-by-default RLS with client
 * role grants revoked, this client must NEVER be imported into browser code.
 */
export function getSupabaseAdminClient(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error(
      "getSupabaseAdminClient() must only be called on the server."
    );
  }

  if (cachedClient) {
    return cachedClient;
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (isUnsetOrPlaceholder(serviceRoleKey)) {
    throw new ServerConfigError(
      "Server database configuration is incomplete."
    );
  }

  const parsedUrl = validateSupabaseAdminUrl(supabaseUrl);

  cachedClient = createClient(parsedUrl.toString(), serviceRoleKey!, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return cachedClient;
}
