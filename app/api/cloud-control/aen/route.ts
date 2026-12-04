import type { NextRequest } from "next/server";

import { createAenOwnerControlHandlers } from "../../../../lib/aen-owner-control-route";
import { createUnavailableAenLocalOperatorClient } from "../../../../lib/aen-owner-control-server";
import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import { HttpError, isMockMode } from "../../../../lib/http";
import { requireWorkspaceOwner } from "../../../../lib/owner-authorization";

export const runtime = "nodejs";

const handlers = createAenOwnerControlHandlers({
  async authorize(request: NextRequest) {
    if (isMockMode()) {
      throw new HttpError(404, "Local AEN owner controls are unavailable in mock mode.");
    }
    const session = await requireProductionSession(request);
    await requireWorkspaceOwner(getDatabaseHandle().db, session.tenantId, session.userId);
  },
  client: createUnavailableAenLocalOperatorClient(),
});

export const GET = (request: NextRequest) => handlers.GET(request);
export const POST = (request: NextRequest) => handlers.POST(request);
