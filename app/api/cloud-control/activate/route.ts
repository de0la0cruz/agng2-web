import { and, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";

import { workspaceMembers } from "@agng/db";

import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import {
  CloudControlActivationInputSchema,
  activateLocalCloudBridge,
} from "../../../../lib/cloud-control-activation";
import { loadCloudControlSnapshot } from "../../../../lib/cloud-control";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  privateNoStore,
  readJsonBody,
  requireMockSession,
} from "../../../../lib/http";

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "cloud-control-activate", 5);
    const activation = CloudControlActivationInputSchema.parse(await readJsonBody(request, 8_192));
    if (isMockMode()) {
      requireMockSession(request);
      return privateNoStore(
        NextResponse.json(
          { error: "Bridge activation is unavailable in deterministic mock mode." },
          { status: 409 },
        ),
      );
    }
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await requireOwner(db, session.tenantId, session.userId);
    const result = await activateLocalCloudBridge({
      db,
      tenantId: session.tenantId,
      userId: session.userId,
      activation,
    });
    return privateNoStore(
      NextResponse.json({
        result,
        snapshot: await loadCloudControlSnapshot(db, session.tenantId),
      }),
    );
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

async function requireOwner(
  db: ReturnType<typeof getDatabaseHandle>["db"],
  tenantId: string,
  userId: string,
): Promise<void> {
  const [membership] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.tenantId, tenantId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  if (membership?.role !== "owner") {
    const error = new Error("Owner access is required.");
    error.name = "AuthorizationError";
    throw error;
  }
}
