import { NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-auth-server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

/**
 * Session inspection endpoint used by the admin UI to verify authentication
 * and obtain the per-session CSRF synchronizer token (never returns the raw
 * cookie token, token_hash, or IP hash).
 */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAdminApiAuth(request, { requireCsrf: false });
  if (!auth.authorized) {
    return auth.response;
  }

  return NextResponse.json(
    {
      authenticated: true,
      csrf_token: auth.session.csrf_token,
      expires_at: auth.session.expires_at,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
