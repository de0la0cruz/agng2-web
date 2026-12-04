import { NextResponse, type NextRequest } from "next/server";

import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import {
  CloudControlQueueCheckInputSchema,
  requestCloudQueueCheck,
  signalRunningCloudBridge,
} from "../../../../lib/cloud-control-queue-check";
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
    enforceRateLimit(request, "cloud-control-queue-check", 12);
    const input = CloudControlQueueCheckInputSchema.parse(await readJsonBody(request, 4_096));
    if (isMockMode()) {
      requireMockSession(request);
      return privateNoStore(NextResponse.json({ duplicate: false, wakeDelivery: "not_running" }));
    }
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    const result = await requestCloudQueueCheck({
      db,
      tenantId: session.tenantId,
      userId: session.userId,
      request: input,
    });
    const wakeDelivery = await signalRunningCloudBridge();
    return privateNoStore(
      NextResponse.json({
        ...result,
        wakeDelivery,
        snapshot: await loadCloudControlSnapshot(db, session.tenantId),
      }),
    );
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
