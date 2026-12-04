import { NextResponse, type NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { auditEvents, createTenantRepository, synthesisRuns } from "@agng/db";

import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  requireMockSession,
} from "../../../../../lib/http";
import { loadLiveSnapshot } from "../../../../../lib/live-store";
import { mockStore } from "../../../../../lib/mock-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "run-cancel", 20);
    const { id } = await context.params;
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.cancelRun(id));
    }
    z.uuid().parse(id);
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    const repository = createTenantRepository(db, session.tenantId);
    let cancelled = await repository.requestSyncCancellation(id);
    if (!cancelled) {
      const rows = await db
        .update(synthesisRuns)
        .set({ cancelRequestedAt: new Date(), status: "cancelled", completedAt: new Date() })
        .where(
          and(
            eq(synthesisRuns.tenantId, session.tenantId),
            eq(synthesisRuns.id, id),
            inArray(synthesisRuns.status, ["queued", "running", "awaiting_approval"]),
          ),
        )
        .returning({ id: synthesisRuns.id });
      cancelled = rows.length === 1;
    }
    if (!cancelled) throw new Error("The run is terminal, missing, or outside this workspace.");
    await db.insert(auditEvents).values({
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: "run.cancellation_requested",
      resourceType: "run",
      resourceId: id,
      details: {},
    });
    const snapshot = await loadLiveSnapshot(db, session);
    return NextResponse.json({ runs: snapshot.runs });
  } catch (error) {
    return jsonError(error);
  }
}
