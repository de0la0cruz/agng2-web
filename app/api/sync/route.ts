import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import {
  enqueueManualDropboxSyncs,
  getProductionDropboxConfig,
} from "../../../lib/dropbox-service";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  requireMockSession,
} from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    if (isMockMode()) {
      requireMockSession(request);
      assertMutationRequest(request);
      enforceRateLimit(request, "sync", 8);
      return NextResponse.json(mockStore.sync(), { status: 202 });
    }
    const session = await requireProductionSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "sync", 8);
    const db = getDatabaseHandle().db;
    const result = await enqueueManualDropboxSyncs({
      db,
      tenantId: session.tenantId,
      userId: session.userId,
      requestKey: request.headers.get("x-idempotency-key") ?? randomUUID(),
      config: getProductionDropboxConfig(),
    });
    const snapshot = await loadLiveSnapshot(db, session);
    return NextResponse.json(snapshot, {
      status: 202,
      headers: {
        "x-agng-matched-roots": String(result.matchedRoots),
        "x-agng-enqueued-runs": String(result.enqueuedRuns),
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}
