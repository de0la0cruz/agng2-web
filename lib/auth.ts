import { eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

import { betterAuthSchema, createDatabase, type DatabaseHandle, workspaceMembers } from "@agng/db";
import { parseServerEnv } from "@agng/shared";

const env = parseServerEnv(process.env);

let databaseHandle: DatabaseHandle | undefined;

function createAuthInstance() {
  const secret = requireSetting(env.AUTH_SECRET, "AUTH_SECRET");
  const databaseUrl = requireSetting(env.DATABASE_URL, "DATABASE_URL");
  databaseHandle = createDatabase(databaseUrl, {
    applicationName: "agng-web-auth",
    maxConnections: 10,
  });
  return betterAuth({
    baseURL: env.APP_BASE_URL,
    secret,
    database: drizzleAdapter(databaseHandle.db, {
      provider: "pg",
      schema: betterAuthSchema,
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
    },
    trustedOrigins: [new URL(env.APP_BASE_URL).origin],
    advanced: {
      useSecureCookies: env.NODE_ENV === "production",
      cookiePrefix: "agng",
    },
  });
}

type AppAuth = ReturnType<typeof createAuthInstance>;
let authInstance: AppAuth | undefined;

export function getAuth(): AppAuth {
  if (env.MOCK_EXTERNAL_SERVICES) {
    throw new Error("Production authentication is disabled in mock mode.");
  }
  if (authInstance) return authInstance;

  authInstance = createAuthInstance();
  return authInstance;
}

export async function requireProductionSession(request: Request): Promise<{
  userId: string;
  tenantId: string;
}> {
  if (env.MOCK_EXTERNAL_SERVICES) {
    throw new Error("Production sessions are unavailable in mock mode.");
  }
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) throw new AuthenticationError();
  const handle = getDatabaseHandle();
  const memberships = await handle.db
    .select({ tenantId: workspaceMembers.tenantId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, session.user.id))
    .limit(2);
  if (memberships.length === 0) throw new AuthorizationError();
  if (memberships.length > 1) {
    throw new AuthorizationError(
      "This account belongs to multiple workspaces; choose an active workspace before continuing.",
    );
  }
  return { userId: session.user.id, tenantId: memberships[0]!.tenantId };
}

export function getDatabaseHandle(): DatabaseHandle {
  if (!databaseHandle) getAuth();
  if (!databaseHandle) throw new Error("The database handle was not initialized.");
  return databaseHandle;
}

export class AuthenticationError extends Error {
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "AuthenticationError";
  }
}

export class AuthorizationError extends Error {
  constructor(message = "Workspace access denied.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

function requireSetting(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is required for production authentication.`);
  return value;
}
