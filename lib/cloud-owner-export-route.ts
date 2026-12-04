import { NextResponse, type NextRequest } from "next/server";

import { UuidSchema, type OwnerMemberExportRetrieval } from "@agng/cloud-contracts";

import { enforceRateLimit, HttpError, jsonError, privateNoStore } from "./http";

export interface OwnerExportRouteDependencies {
  authorize(request: NextRequest): Promise<{ tenantId: string }>;
  load(tenantId: string, commandId: string): Promise<OwnerMemberExportRetrieval | undefined>;
}

export function createOwnerExportGetHandler(dependencies: OwnerExportRouteDependencies) {
  return async function GET(
    request: NextRequest,
    context: { params: Promise<{ commandId: string }> },
  ): Promise<Response> {
    try {
      const { commandId: candidate } = await context.params;
      const command = UuidSchema.safeParse(candidate);
      if (!command.success || request.nextUrl.search !== "") {
        throw new HttpError(404, "Finalized owner export was not found.");
      }
      enforceRateLimit(request, "cloud-control-owner-export", 20);
      const session = await dependencies.authorize(request);
      const retrieval = await dependencies.load(session.tenantId, command.data);
      if (!retrieval || retrieval.commandId !== command.data) {
        throw new HttpError(404, "Finalized owner export was not found.");
      }
      return new NextResponse(retrieval.canonicalDocument, {
        status: 200,
        headers: ownerExportResponseHeaders(retrieval),
      });
    } catch (error) {
      return privateNoStore(jsonError(error));
    }
  };
}

function ownerExportResponseHeaders(retrieval: OwnerMemberExportRetrieval): HeadersInit {
  return {
    "Cache-Control": "private, no-store, max-age=0",
    "Content-Disposition": `attachment; filename="agng-member-export-${retrieval.exportId}.json"`,
    "Content-Length": String(retrieval.documentBytes),
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Type": "application/json; charset=utf-8",
    Pragma: "no-cache",
    Vary: "Cookie",
    "X-AGNG-Owner-Export-Command-Id": retrieval.commandId,
    "X-AGNG-Owner-Export-Document-SHA256": retrieval.documentSha256,
    "X-AGNG-Owner-Export-Export-Id": retrieval.exportId,
    "X-AGNG-Owner-Export-Finalized-At": retrieval.finalizedAt,
    "X-AGNG-Owner-Export-Member-Id": retrieval.internalMemberId,
    "X-AGNG-Owner-Export-Record-Count": String(retrieval.recordCount),
    "X-AGNG-Owner-Export-Retention-Expires-At": retrieval.retentionExpiresAt,
    "X-AGNG-Owner-Export-Row-Version": String(retrieval.rowVersion),
    "X-Content-Type-Options": "nosniff",
  };
}
