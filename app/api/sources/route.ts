import { NextResponse, type NextRequest } from "next/server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { auditEvents, documents } from "@agng/db";
import { sha256 } from "@agng/shared";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

const inputSchema = z.object({ documentIds: z.array(z.string().min(1)).max(100) });

export async function PUT(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "source-selection", 60);
    const input = inputSchema.parse(await readJsonBody(request, 16_384));
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.selectDocuments(input.documentIds));
    }
    const session = await requireProductionSession(request);
    const documentIds = [...new Set(input.documentIds)].sort();
    if (documentIds.some((id) => !z.uuid().safeParse(id).success)) {
      throw new Error("Every selected source must be a valid document ID.");
    }
    const db = getDatabaseHandle().db;
    const authorized =
      documentIds.length === 0
        ? []
        : await db
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.tenantId, session.tenantId),
                inArray(documents.id, documentIds),
                eq(documents.status, "searchable"),
                isNull(documents.tombstonedAt),
              ),
            );
    if (authorized.length !== documentIds.length) {
      throw new Error("A selected source is stale, unsearchable, or outside this workspace.");
    }
    await db.insert(auditEvents).values({
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: "source_set.changed",
      resourceType: "document_selection",
      details: {
        sourceCount: documentIds.length,
        sourceSetHash: sha256(documentIds.join("\n")),
      },
    });
    return NextResponse.json(await loadLiveSnapshot(db, session, documentIds));
  } catch (error) {
    return jsonError(error);
  }
}
