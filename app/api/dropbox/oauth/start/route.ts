import { NextResponse, type NextRequest } from "next/server";

import {
  AuthenticationError,
  AuthorizationError,
  getDatabaseHandle,
  requireProductionSession,
} from "../../../../../lib/auth";
import {
  DropboxServiceError,
  getProductionDropboxConfig,
  startDropboxOAuth,
} from "../../../../../lib/dropbox-service";
import { assertMutationRequest, csrfToken, enforceRateLimit } from "../../../../../lib/http";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    getProductionDropboxConfig();
    await requireProductionSession(request);
    enforceRateLimit(request, "dropbox-oauth-csrf", 20);
    const response = NextResponse.json(
      { ready: true },
      { headers: { "cache-control": "no-store" } },
    );
    response.cookies.set("agng_csrf", csrfToken(), {
      httpOnly: false,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 15 * 60,
    });
    return response;
  } catch (error) {
    return oauthRouteError(error);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const config = getProductionDropboxConfig();
    const session = await requireProductionSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "dropbox-oauth-start", 10);
    const result = await startDropboxOAuth({
      db: getDatabaseHandle().db,
      tenantId: session.tenantId,
      userId: session.userId,
      config,
    });
    return NextResponse.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return oauthRouteError(error);
  }
}

function oauthRouteError(error: unknown): NextResponse {
  if (error instanceof AuthenticationError) {
    return NextResponse.json({ error: error.message }, { status: 401 });
  }
  if (error instanceof AuthorizationError) {
    return NextResponse.json({ error: error.message }, { status: 403 });
  }
  if (error instanceof DropboxServiceError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json(
    { error: "Dropbox authorization could not be started." },
    { status: 400 },
  );
}
