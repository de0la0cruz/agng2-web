import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { parseServerEnv } from "@agng/shared";

import {
  AuthenticationError,
  AuthorizationError,
  getDatabaseHandle,
  requireProductionSession,
} from "../../../../lib/auth";
import {
  disconnectDropbox,
  DropboxServiceError,
  getProductionDropboxConfig,
  readBoundedRequestBody,
} from "../../../../lib/dropbox-service";
import {
  assertMutationRequest,
  enforceRateLimit,
  jsonError,
  requireMockSession,
} from "../../../../lib/http";
import { mockStore } from "../../../../lib/mock-store";

const inputSchema = z.object({
  deleteData: z.boolean(),
  connectionId: z.uuid().optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const env = parseServerEnv(process.env);
    if (env.MOCK_EXTERNAL_SERVICES) {
      requireMockSession(request);
      assertMutationRequest(request);
      enforceRateLimit(request, "dropbox-disconnect", 5);
      const input = await parseInput(request);
      return NextResponse.json(mockStore.disconnect(input.deleteData));
    }
    const session = await requireProductionSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "dropbox-disconnect", 5);
    const input = await parseInput(request);
    const result = await disconnectDropbox({
      db: getDatabaseHandle().db,
      tenantId: session.tenantId,
      userId: session.userId,
      deleteData: input.deleteData,
      config: getProductionDropboxConfig(),
      ...(input.connectionId === undefined ? {} : { connectionId: input.connectionId }),
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return NextResponse.json({ error: error.message }, { status: 401 });
    }
    if (error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    if (error instanceof DropboxServiceError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return jsonError(error);
  }
}

async function parseInput(request: NextRequest): Promise<z.infer<typeof inputSchema>> {
  const bytes = await readBoundedRequestBody(request, 4_096);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new DropboxServiceError(400, "Request body must be valid UTF-8 JSON.");
  }
  return inputSchema.parse(parsed);
}
