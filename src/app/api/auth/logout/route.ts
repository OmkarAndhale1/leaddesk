import { NextResponse } from "next/server";
import { createSupabaseAuthDeps } from "@/lib/admin-auth-server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  getClearSessionCookieOptions,
  processAdminLogout,
} from "@/lib/auth";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Admin logout endpoint.
 * Enforces Origin and CSRF checks when an active session exists, revokes the
 * session server-side in `admin_sessions`, and clears the browser cookie.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let deps;
  try {
    deps = createSupabaseAuthDeps();
  } catch {
    console.error("[api/auth/logout] Missing or invalid server configuration");
    const response = NextResponse.json(
      {
        error: "Authentication service is temporarily unavailable.",
        code: "server_config_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
    response.cookies.set(
      ADMIN_SESSION_COOKIE_NAME,
      "",
      getClearSessionCookieOptions()
    );
    return response;
  }

  let outcome;
  try {
    outcome = await processAdminLogout(request.headers, deps);
  } catch {
    console.error("[api/auth/logout] Failed to revoke admin session");
    return NextResponse.json(
      {
        error: "Unable to sign out right now. Please try again.",
        code: "internal_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const response = NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: NO_STORE_HEADERS,
  });

  if (outcome.clearCookie) {
    response.cookies.set(
      ADMIN_SESSION_COOKIE_NAME,
      "",
      outcome.cookieOptions
    );
  }

  return response;
}
