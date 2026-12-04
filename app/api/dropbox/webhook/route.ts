import { NextResponse, type NextRequest } from "next/server";

import {
  createDropboxWebhookChallengeResponse,
  DropboxWebhookVerificationError,
} from "@agng/dropbox";

import { getDatabaseHandle } from "../../../../lib/auth";
import {
  DropboxServiceError,
  authenticateDropboxWebhook,
  enqueueDropboxWebhookSyncs,
  getProductionDropboxConfig,
  readBoundedDropboxWebhookBody,
} from "../../../../lib/dropbox-service";
import { enforceRateLimit, HttpError } from "../../../../lib/http";

export function GET(request: NextRequest): Response {
  try {
    enforceRateLimit(request, "dropbox-webhook-challenge", 120);
    getProductionDropboxConfig();
    const challenge = request.nextUrl.searchParams.get("challenge") ?? "";
    const response = createDropboxWebhookChallengeResponse(challenge);
    return new Response(response.body, { status: 200, headers: response.headers });
  } catch (error) {
    const status =
      error instanceof HttpError
        ? error.status
        : error instanceof DropboxServiceError
          ? error.status
          : 400;
    return new Response("Invalid webhook challenge.", {
      status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  try {
    enforceRateLimit(request, "dropbox-webhook", 600);
    const config = getProductionDropboxConfig();
    const rawBody = await readBoundedDropboxWebhookBody(request);
    const payload = authenticateDropboxWebhook({
      rawBody,
      signature: request.headers.get("x-dropbox-signature"),
      config,
    });
    await enqueueDropboxWebhookSyncs({
      db: getDatabaseHandle().db,
      payload,
      config,
    });
    return new Response(null, { status: 200 });
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof DropboxWebhookVerificationError) {
      return new Response("Invalid webhook signature.", { status: 403 });
    }
    const status = error instanceof DropboxServiceError ? error.status : 503;
    return NextResponse.json({ error: "Dropbox webhook processing failed." }, { status });
  }
}
