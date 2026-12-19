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

  if (isUnsetOrPlaceholder(supabaseUrl) || isUnsetOrPlaceholder(serviceRoleKey)) {
    throw new ServerConfigError(
      "Server database configuration is incomplete."
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(supabaseUrl!);
  } catch {
    throw new ServerConfigError("SUPABASE_URL is not a valid URL.");
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new ServerConfigError("SUPABASE_URL must use http or https.");
  }

  cachedClient = createClient(supabaseUrl!, serviceRoleKey!, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return cachedClient;
}
