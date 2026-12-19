import { NextResponse } from "next/server";
import { createSupabaseAuthDeps } from "@/lib/admin-auth-server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  authenticateAdminLogin,
  MAX_LOGIN_BODY_BYTES,
} from "@/lib/auth";
import { parseJsonWithSizeLimit } from "@/lib/lead-intake";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Admin login endpoint.
 * Enforces Origin check, body size cap, IP rate limiting (5/15m), scrypt
 * verification, and opaque HTTP-only session cookie issuance.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const parsedBody = await parseJsonWithSizeLimit(request, MAX_LOGIN_BODY_BYTES);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: parsedBody.error, code: parsedBody.code },
      { status: parsedBody.status, headers: NO_STORE_HEADERS }
    );
  }

  let deps;
  try {
    deps = createSupabaseAuthDeps();
  } catch {
    console.error("[api/auth/login] Missing or invalid server configuration");
    return NextResponse.json(
      {
        error: "Authentication is temporarily unavailable.",
        code: "server_config_error",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const outcome = await authenticateAdminLogin(
    parsedBody.data,
    request.headers,
    deps
  );

  const response = NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(outcome.headers ?? {}),
    },
  });

  if (outcome.sessionCookie) {
    response.cookies.set(
      ADMIN_SESSION_COOKIE_NAME,
      outcome.sessionCookie.value,
      outcome.sessionCookie.options
    );
  }

  return response;
}
