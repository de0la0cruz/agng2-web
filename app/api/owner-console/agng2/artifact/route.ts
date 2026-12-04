import { NextResponse, type NextRequest } from "next/server";

import { loadBoundCergArtifact } from "../../../../../lib/agng2-owner-console-server";
import { requireProductionSession } from "../../../../../lib/auth";
import { isMockMode, jsonError, privateNoStore, requireMockSession } from "../../../../../lib/http";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    if (isMockMode()) requireMockSession(request);
    else await requireProductionSession(request);
    return privateNoStore(
      new NextResponse(await loadBoundCergArtifact(), {
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    );
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
