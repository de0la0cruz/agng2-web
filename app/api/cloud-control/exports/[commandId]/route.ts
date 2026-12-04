import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import { loadLocalOwnerMemberExport } from "../../../../../lib/cloud-owner-export";
import { createOwnerExportGetHandler } from "../../../../../lib/cloud-owner-export-route";
import { isMockMode, requireMockSession } from "../../../../../lib/http";
import { requireWorkspaceOwner } from "../../../../../lib/owner-authorization";

export const runtime = "nodejs";

export const GET = createOwnerExportGetHandler({
  async authorize(request) {
    if (isMockMode()) return requireMockSession(request);
    const session = await requireProductionSession(request);
    await requireWorkspaceOwner(getDatabaseHandle().db, session.tenantId, session.userId);
    return { tenantId: session.tenantId };
  },
  async load(tenantId, commandId) {
    if (isMockMode()) return undefined;
    return loadLocalOwnerMemberExport({
      db: getDatabaseHandle().db,
      tenantId,
      commandId,
    });
  },
});
