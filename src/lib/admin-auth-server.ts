import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  authorizeAdminRequest,
  isValidSessionTokenFormat,
  verifyAdminSessionToken,
  type AdminAuthDeps,
  type AdminSessionRecord,
} from "@/lib/auth";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import type { RateLimitResult } from "@/lib/types";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Wires the framework-agnostic auth helpers to the real Supabase service-role
 * client. Must only be called on the server.
 */
export function createSupabaseAuthDeps(): AdminAuthDeps {
  const supabase = getSupabaseAdminClient();

  return {
    checkRateLimit: async ({ bucketKey, maxHits, windowSeconds }) => {
      const { data, error } = await supabase.rpc("check_rate_limit", {
        p_bucket_key: bucketKey,
        p_max_hits: maxHits,
        p_window_seconds: windowSeconds,
      });
      if (error || !data) {
        throw new Error(error?.code ?? "rate_limit_rpc_error");
      }
      return data as RateLimitResult;
    },

    createSession: async ({
      tokenHash,
      csrfToken,
      ipHash,
      userAgent,
      expiresAt,
    }) => {
      const { data, error } = await supabase
        .from("admin_sessions")
        .insert({
          token_hash: tokenHash,
          csrf_token: csrfToken,
          ip_hash: ipHash,
          user_agent: userAgent,
          expires_at: expiresAt,
        })
        .select("id, expires_at")
        .single();

      if (error || !data) {
        throw new Error(error?.code ?? "create_session_error");
      }
      return data as { id: string; expires_at: string };
    },

    findSessionByTokenHash: async (tokenHash) => {
      const { data, error } = await supabase
        .from("admin_sessions")
        .select(
          "id, token_hash, csrf_token, ip_hash, user_agent, created_at, last_seen_at, expires_at, revoked_at"
        )
        .eq("token_hash", tokenHash)
        .maybeSingle();

      if (error) {
        throw new Error(error.code ?? "find_session_error");
      }
      return (data as AdminSessionRecord | null) ?? null;
    },

    touchSessionLastSeen: async (sessionId) => {
      await supabase
        .from("admin_sessions")
        .update({ last_seen_at: new Date().toISOString() })
        .eq("id", sessionId);
    },

    revokeSessionByTokenHash: async (tokenHash) => {
      const { error } = await supabase
        .from("admin_sessions")
        .update({ revoked_at: new Date().toISOString() })
        .eq("token_hash", tokenHash)
        .is("revoked_at", null);

      if (error) {
        throw new Error(error.code ?? "revoke_session_error");
      }
    },
  };
}

/**
 * Reusable guard for all protected admin API routes. Returns either the
 * authenticated session or a ready-to-return 401/403/500 NextResponse.
 */
export async function requireAdminApiAuth(
  request: Request,
  options: { requireCsrf?: boolean } = {}
): Promise<
  | { authorized: true; session: AdminSessionRecord }
  | { authorized: false; response: NextResponse }
> {
  let deps: AdminAuthDeps;
  try {
    deps = createSupabaseAuthDeps();
  } catch {
    console.error("[admin-auth] Database client initialization failed");
    return {
      authorized: false,
      response: NextResponse.json(
        {
          error: "Service is temporarily unavailable.",
          code: "server_config_error",
        },
        { status: 500, headers: NO_STORE_HEADERS }
      ),
    };
  }

  let result;
  try {
    result = await authorizeAdminRequest(request.headers, deps, options);
  } catch {
    console.error("[admin-auth] Session verification failed");
    return {
      authorized: false,
      response: NextResponse.json(
        {
          error: "Authentication service is temporarily unavailable.",
          code: "internal_error",
        },
        { status: 500, headers: NO_STORE_HEADERS }
      ),
    };
  }

  if (!result.authorized) {
    return {
      authorized: false,
      response: NextResponse.json(result.body, {
        status: result.status,
        headers: NO_STORE_HEADERS,
      }),
    };
  }

  return { authorized: true, session: result.session };
}

/**
 * Server Component helper (must be called inside a <Suspense> boundary when
 * Next.js Cache Components is enabled).
 */
export async function getActiveServerAdminSession(): Promise<AdminSessionRecord | null> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null;
  if (!isValidSessionTokenFormat(rawToken)) return null;

  try {
    const deps = createSupabaseAuthDeps();
    const check = await verifyAdminSessionToken(rawToken, deps);
    return check.valid ? check.session : null;
  } catch {
    return null;
  }
}
