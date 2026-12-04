import { NextResponse, type NextRequest } from "next/server";
import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import {
  CloudControlCommandInputSchema,
  CloudControlCommandReceiptSchema,
  loadCloudControlSnapshot,
  mockCloudControlSnapshot,
  queueCloudControlCommand,
} from "../../../lib/cloud-control";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  privateNoStore,
  readJsonBody,
  requireMockSession,
} from "../../../lib/http";
import { requireWorkspaceOwner } from "../../../lib/owner-authorization";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "cloud-control-read", 120);
    if (isMockMode()) {
      requireMockSession(request);
      return privateNoStore(NextResponse.json(mockCloudControlSnapshot()));
    }
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await requireWorkspaceOwner(db, session.tenantId, session.userId);
    return privateNoStore(NextResponse.json(await loadCloudControlSnapshot(db, session.tenantId)));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "cloud-control-command", 20);
    const input = CloudControlCommandInputSchema.parse(await readJsonBody(request, 8_192));
    if (isMockMode()) {
      requireMockSession(request);
      return privateNoStore(
        NextResponse.json({
          receipt: CloudControlCommandReceiptSchema.parse({
            receiptVersion: "agng-local-cloud-command-receipt-v1",
            // The conspicuous mock has no command table; its one-use UUID is the stable test identity.
            commandId: input.idempotencyKey,
            commandKind: input.commandKind,
            duplicate: false,
          }),
          snapshot: mockCloudControlSnapshot(),
        }),
      );
    }
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await requireWorkspaceOwner(db, session.tenantId, session.userId);
    const queued = await queueCloudControlCommand({
      db,
      tenantId: session.tenantId,
      userId: session.userId,
      command: input,
    });
    return privateNoStore(
      NextResponse.json({
        receipt: CloudControlCommandReceiptSchema.parse({
          receiptVersion: "agng-local-cloud-command-receipt-v1",
          commandId: queued.commandId,
          commandKind: input.commandKind,
          duplicate: queued.duplicate,
        }),
        snapshot: await loadCloudControlSnapshot(db, session.tenantId),
      }),
    );
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
