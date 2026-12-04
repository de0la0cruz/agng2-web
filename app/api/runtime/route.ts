import { NextResponse, type NextRequest } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { auditEvents, corpusRoots, workspaceRuntimeProfiles } from "@agng/db";
import { AUDITED_CORPUS_BOUNDARY_PROFILE } from "@agng/regex-ontology";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import {
  assertMutationRequest,
  csrfToken,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

const updateSchema = z.object({ enabled: z.boolean() }).strict();

export function GET(): NextResponse {
  const response = NextResponse.json(
    { mockExternalServices: process.env.MOCK_EXTERNAL_SERVICES !== "false" },
    { headers: { "cache-control": "no-store" } },
  );
  response.cookies.set("agng_csrf", csrfToken(), {
    httpOnly: false,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 8,
  });
  return response;
}

/**
 * Authenticated, auditable inert-state selector for Phase 7. Disabling also
 * pauses only the audited root; enabling resumes it when it already exists.
 * Legacy corpus roots and synthesis recipes are deliberately untouched.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "runtime-phase7", 10);
    const { enabled } = updateSchema.parse(await readJsonBody(request, 1_024));
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.updatePhase7Runtime(enabled));
    }

    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    await db.transaction(async (transaction) => {
      const [profile] = await transaction
        .update(workspaceRuntimeProfiles)
        .set({
          readingProtocolEnabled: enabled,
          corpusArtifactEnabled: enabled,
          updatedByUserId: session.userId,
          updatedAt: new Date(),
        })
        .where(eq(workspaceRuntimeProfiles.tenantId, session.tenantId))
        .returning({ tenantId: workspaceRuntimeProfiles.tenantId });
      if (!profile) throw new Error("The Phase 7 workspace runtime profile is not provisioned.");

      const affectedRoots = await transaction
        .update(corpusRoots)
        .set({ status: enabled ? "active" : "paused", updatedAt: new Date() })
        .where(
          and(
            eq(corpusRoots.tenantId, session.tenantId),
            eq(corpusRoots.boundaryProfile, AUDITED_CORPUS_BOUNDARY_PROFILE),
            isNull(corpusRoots.deletedAt),
          ),
        )
        .returning({ id: corpusRoots.id });
      await transaction.insert(auditEvents).values({
        tenantId: session.tenantId,
        actorUserId: session.userId,
        action: enabled ? "phase7.runtime.enabled" : "phase7.runtime.disabled",
        resourceType: "workspace_runtime_profile",
        resourceId: session.tenantId,
        details: {
          readingProtocolEnabled: enabled,
          corpusArtifactEnabled: enabled,
          auditedRootStatus: enabled ? "active" : "paused",
          affectedRootCount: affectedRoots.length,
        },
      });
    });
    return NextResponse.json(await loadLiveSnapshot(db, session));
  } catch (error) {
    return jsonError(error);
  }
}
