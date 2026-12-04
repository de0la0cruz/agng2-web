import { NextResponse, type NextRequest } from "next/server";

import { exactSearchSchema } from "@agng/shared";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import { filterDocuments } from "../../../lib/document-search";
import { enforceRateLimit, isMockMode, jsonError, requireMockSession } from "../../../lib/http";
import { loadLiveSnapshot } from "../../../lib/live-store";
import { mockStore } from "../../../lib/mock-store";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "document-search", 120);
    const parameters = request.nextUrl.searchParams;
    const search = exactSearchSchema.parse({
      query: parameters.get("query")?.slice(0, 500) ?? "",
      ...(parameters.get("exactName") ? { exactName: parameters.get("exactName") } : {}),
      ...(parameters.get("pathPrefix") ? { pathPrefix: parameters.get("pathPrefix") } : {}),
      ...(parameters.get("extension") ? { extension: parameters.get("extension") } : {}),
      ...(parameters.get("modifiedAfter")
        ? { modifiedAfter: parameters.get("modifiedAfter") }
        : {}),
      ...(parameters.get("modifiedBefore")
        ? { modifiedBefore: parameters.get("modifiedBefore") }
        : {}),
      ...(parameters.get("dropboxFileId")
        ? { dropboxFileId: parameters.get("dropboxFileId") }
        : {}),
    });
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json({
        documents: filterDocuments(mockStore.snapshot().documents, search),
      });
    }
    const session = await requireProductionSession(request);
    const snapshot = await loadLiveSnapshot(getDatabaseHandle().db, session);
    return NextResponse.json({
      documents: filterDocuments(snapshot.documents, search),
    });
  } catch (error) {
    return jsonError(error);
  }
}
