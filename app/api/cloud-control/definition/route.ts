import { and, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";

import { workspaceMembers } from "@agng/db";

import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import {
  loadCloudControlSnapshot,
  mockCloudControlSnapshot,
  queueCloudControlCommand,
} from "../../../../lib/cloud-control";
import { buildDefinitionPublicationCommand } from "../../../../lib/cloud-control-definition";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  privateNoStore,
  readJsonBody,
  requireMockSession,
} from "../../../../lib/http";

/** Owner-only checksum boundary; the browser never supplies a trusted definition hash. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "cloud-control-definition", 10);
    const command = buildDefinitionPublicationCommand(await readJsonBody(request, 32_768));
    if (isMockMode()) {
      requireMockSession(request);
      return privateNoStore(NextResponse.json(mockCloudControlSnapshot()));
    }
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await requireOwner(db, session.tenantId, session.userId);
    await queueCloudControlCommand({
      db,
      tenantId: session.tenantId,
      userId: session.userId,
      command,
    });
    return privateNoStore(NextResponse.json(await loadCloudControlSnapshot(db, session.tenantId)));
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
