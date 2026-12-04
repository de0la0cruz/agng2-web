import { NextResponse, type NextRequest } from "next/server";

import { requireProductionSession } from "../../../../lib/auth";
import { isMockMode, jsonError, privateNoStore, requireMockSession } from "../../../../lib/http";
import { loadHandshakeOperationsSnapshot } from "../../../../lib/handshake-operations";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    if (isMockMode()) {
      requireMockSession(request);
    } else {
      await requireProductionSession(request);
    }
    return privateNoStore(NextResponse.json(await loadHandshakeOperationsSnapshot()));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
