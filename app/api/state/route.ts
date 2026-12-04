import { NextResponse, type NextRequest } from "next/server";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import { enforceRateLimit, isMockMode, jsonError, requireMockSession } from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "workspace-state", 120);
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.snapshot());
    }
    const session = await requireProductionSession(request);
    return NextResponse.json(await loadLiveSnapshot(getDatabaseHandle().db, session));
  } catch (error) {
    return jsonError(error);
  }
}
