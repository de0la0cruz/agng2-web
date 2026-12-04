import { NextResponse, type NextRequest } from "next/server";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import { enforceRateLimit, isMockMode, jsonError, requireMockSession } from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "run-history", 120);
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json({ runs: mockStore.snapshot().runs });
    }
    const session = await requireProductionSession(request);
    const snapshot = await loadLiveSnapshot(getDatabaseHandle().db, session);
    return NextResponse.json({ runs: snapshot.runs });
  } catch (error) {
    return jsonError(error);
  }
}
