import { NextResponse, type NextRequest } from "next/server";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";

import {
  auditEvents,
  corpusRoots,
  dropboxConnections,
  outputRoots,
  privacyConsents,
} from "@agng/db";
import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import { planCorpusBoundaryUpdate } from "../../../../lib/corpus-boundaries";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../../lib/http";
import { loadLiveSnapshot } from "../../../../lib/live-store";
import { mockStore } from "../../../../lib/mock-store";

const inputSchema = z.object({
  sourceRoots: z.array(z.string().startsWith("/")).min(1).max(20),
  outputRoot: z.string().startsWith("/"),
  privacyAccepted: z.literal(true),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "corpus-configure", 20);
    const input = inputSchema.parse(await readJsonBody(request, 32_768));
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.configure(input));
    }

    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await db.transaction(async (transaction) => {
      const [connection] = await transaction
        .select({ id: dropboxConnections.id })
        .from(dropboxConnections)
        .where(
          and(
            eq(dropboxConnections.tenantId, session.tenantId),
            eq(dropboxConnections.status, "active"),
          ),
        )
        .orderBy(desc(dropboxConnections.updatedAt))
        .limit(1)
        .for("update");
      if (!connection) throw new Error("Connect Dropbox before configuring corpus folders.");

      const existingRoots = await transaction
        .select({
          id: corpusRoots.id,
          displayPath: corpusRoots.displayPath,
          status: corpusRoots.status,
        })
        .from(corpusRoots)
        .where(
          and(
            eq(corpusRoots.tenantId, session.tenantId),
            eq(corpusRoots.connectionId, connection.id),
            ne(corpusRoots.status, "deleted"),
          ),
        );
      const boundaryPlan = planCorpusBoundaryUpdate({
        submittedSourceRoots: input.sourceRoots,
        submittedOutputRoot: input.outputRoot,
        existingRoots,
      });
      const { sourceRoots, outputRoot } = boundaryPlan;

      const [consent] = await transaction
        .insert(privacyConsents)
        .values({
          tenantId: session.tenantId,
          userId: session.userId,
          noticeVersion: "v1",
          status: "accepted",
          acceptedAt: new Date(),
          withdrawnAt: null,
        })
        .onConflictDoUpdate({
          target: [privacyConsents.tenantId, privacyConsents.userId, privacyConsents.noticeVersion],
          set: { status: "accepted", acceptedAt: new Date(), withdrawnAt: null },
        })
        .returning({ id: privacyConsents.id });
      if (!consent) throw new Error("Privacy consent could not be recorded.");

      if (boundaryPlan.pauseRootIds.length > 0) {
        await transaction
          .update(corpusRoots)
          .set({ status: "paused", updatedAt: new Date() })
          .where(
            and(
              eq(corpusRoots.tenantId, session.tenantId),
              eq(corpusRoots.connectionId, connection.id),
              eq(corpusRoots.status, "active"),
              inArray(corpusRoots.id, boundaryPlan.pauseRootIds),
            ),
          );
      }

      for (const sourceRoot of sourceRoots) {
        await transaction
          .insert(corpusRoots)
          .values({
            tenantId: session.tenantId,
            connectionId: connection.id,
            name: pathName(sourceRoot),
            displayPath: sourceRoot,
            normalizedPath: sourceRoot.toLocaleLowerCase("en-US"),
            recursive: true,
            status: "active",
            consentId: consent.id,
          })
          .onConflictDoUpdate({
            target: [corpusRoots.tenantId, corpusRoots.connectionId, corpusRoots.normalizedPath],
            set: {
              displayPath: sourceRoot,
              name: pathName(sourceRoot),
              recursive: true,
              status: "active",
              consentId: consent.id,
              deletedAt: null,
              updatedAt: new Date(),
            },
          });
      }

      await transaction
        .update(outputRoots)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(outputRoots.tenantId, session.tenantId), eq(outputRoots.isDefault, true)));
      await transaction
        .insert(outputRoots)
        .values({
          tenantId: session.tenantId,
          connectionId: connection.id,
          name: pathName(outputRoot),
          displayPath: outputRoot,
          normalizedPath: outputRoot.toLocaleLowerCase("en-US"),
          isDefault: true,
          status: "active",
        })
        .onConflictDoUpdate({
          target: [outputRoots.tenantId, outputRoots.connectionId, outputRoots.normalizedPath],
          set: {
            displayPath: outputRoot,
            name: pathName(outputRoot),
            isDefault: true,
            status: "active",
            deletedAt: null,
            updatedAt: new Date(),
          },
        });
      await transaction.insert(auditEvents).values({
        tenantId: session.tenantId,
        actorUserId: session.userId,
        action: "corpus.boundaries.configured",
        resourceType: "corpus",
        details: {
          sourceRootCount: sourceRoots.length,
          pausedRootCount: boundaryPlan.pauseRootIds.length,
          outputConfigured: true,
        },
      });
    });

    return NextResponse.json(await loadLiveSnapshot(db, session));
  } catch (error) {
    return jsonError(error);
  }
}

function pathName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? "Dropbox";
}
