import { and, eq } from "drizzle-orm";

import { workspaceMembers, type Database } from "@agng/db";

/** Authorization is derived only from the authenticated session's local workspace membership. */
export async function requireWorkspaceOwner(
  db: Database,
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
