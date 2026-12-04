import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import {
  cancelDropboxOAuth,
  completeDropboxOAuth,
  getProductionDropboxConfig,
} from "../../../../../lib/dropbox-service";
import { enforceRateLimit } from "../../../../../lib/http";

const stateSchema = z.string().regex(/^[A-Za-z0-9_-]{43,256}$/u);
const codeSchema = z.string().min(1).max(4_096);

export async function GET(request: NextRequest): Promise<NextResponse> {
  let appBaseUrl = process.env.APP_BASE_URL ?? "http://localhost:3000";
  try {
    const config = getProductionDropboxConfig();
    appBaseUrl = config.appBaseUrl;
    enforceRateLimit(request, "dropbox-oauth-callback", 30);
    const session = await requireProductionSession(request);
    const state = stateSchema.parse(request.nextUrl.searchParams.get("state"));
    const providerError = request.nextUrl.searchParams.get("error");
    if (providerError !== null) {
      await cancelDropboxOAuth({
        db: getDatabaseHandle().db,
        tenantId: session.tenantId,
        userId: session.userId,
        state,
        requestUrl: request.url,
        config,
      });
      return redirectToCorpus(appBaseUrl, "declined");
    }
    const code = codeSchema.parse(request.nextUrl.searchParams.get("code"));
    await completeDropboxOAuth({
      db: getDatabaseHandle().db,
      tenantId: session.tenantId,
      userId: session.userId,
      code,
      state,
      requestUrl: request.url,
      config,
    });
    return redirectToCorpus(appBaseUrl, "connected");
  } catch (error) {
    const diagnostic = oauthCallbackDiagnostic(error);
    console.error("Dropbox OAuth callback failed.", diagnostic);
    return redirectToCorpus(appBaseUrl, "oauth_error");
  }
}

function oauthCallbackDiagnostic(error: unknown): {
  name: string;
  code?: string;
  operation?: string;
  status?: number;
  causeName?: string;
} {
  const record = typeof error === "object" && error !== null ? error : {};
  const cause = "cause" in record ? record.cause : undefined;
  return {
    name: error instanceof Error ? error.name : typeof error,
    ...(typeof (record as { code?: unknown }).code === "string"
      ? { code: (record as { code: string }).code }
      : {}),
    ...(typeof (record as { operation?: unknown }).operation === "string"
      ? { operation: (record as { operation: string }).operation }
      : {}),
    ...(typeof (record as { status?: unknown }).status === "number"
      ? { status: (record as { status: number }).status }
      : {}),
    ...(cause instanceof Error ? { causeName: cause.name } : {}),
  };
}

function redirectToCorpus(appBaseUrl: string, status: string): NextResponse {
  const destination = new URL("/corpus", appBaseUrl);
  destination.searchParams.set("dropbox", status);
  return NextResponse.redirect(destination, 303);
}
