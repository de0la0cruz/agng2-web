import { NextResponse, type NextRequest } from "next/server";

import {
  assertMutationRequest,
  enforceRateLimit,
  jsonError,
  requireMockSession,
} from "../../../../lib/http";
import { mockStore } from "../../../../lib/mock-store";

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    requireMockSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "dropbox-connect", 10);
    return NextResponse.json(mockStore.connect());
  } catch (error) {
    return jsonError(error);
  }
}
