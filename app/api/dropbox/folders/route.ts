import { and, desc, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";

import { dropboxConnections } from "@agng/db";
import { normalizeDropboxPath } from "@agng/dropbox";

import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import {
  getProductionDropboxConfig,
  getTenantDropboxAdapter,
} from "../../../../lib/dropbox-service";
import { enforceRateLimit, isMockMode, jsonError, requireMockSession } from "../../../../lib/http";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "dropbox-folder-browse", 30);
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json({
        folders: [
          { id: "id:mock-source", path: "/AGNG Sources", readOnly: false },
          { id: "id:mock-output", path: "/AGNG Output", readOnly: false },
        ],
      });
    }
    const session = await requireProductionSession(request);
    const path = normalizeDropboxPath(request.nextUrl.searchParams.get("path") ?? "/");
    const db = getDatabaseHandle().db;
    const [connection] = await db
      .select({ id: dropboxConnections.id })
      .from(dropboxConnections)
      .where(
        and(
          eq(dropboxConnections.tenantId, session.tenantId),
          eq(dropboxConnections.status, "active"),
        ),
      )
      .orderBy(desc(dropboxConnections.updatedAt))
      .limit(1);
    if (!connection) throw new Error("Connect Dropbox before browsing folders.");
    const adapter = await getTenantDropboxAdapter({
      db,
      tenantId: session.tenantId,
      connectionId: connection.id,
      config: getProductionDropboxConfig(),
    });
    const listing = await adapter.listFolderSnapshot({
      path,
      recursive: true,
      includeDeleted: false,
    });
    return NextResponse.json({
      folders: listing.entries
        .filter((entry) => entry.kind === "folder")
        .slice(0, 1_000)
        .map((entry) => ({
          id: entry.id,
          path: entry.displayPath,
          readOnly: entry.readOnly,
        })),
      cursor: listing.cursor,
    });
  } catch (error) {
    return jsonError(error);
  }
}
