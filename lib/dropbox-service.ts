import { createHash, randomUUID } from "node:crypto";

import { Queue } from "bullmq";
import { and, eq, gt, inArray, isNull, lt, ne, or } from "drizzle-orm";

import {
  auditEvents,
  cleanupRuns,
  corpusRoots,
  dropboxConnections,
  dropboxOauthStates,
  outputRoots,
  syncCursors,
  syncRuns,
  synthesisRuns,
  synthesisSources,
  type Database,
} from "@agng/db";
import {
  DROPBOX_REQUIRED_SCOPES,
  DropboxAdapterError,
  OAuthStateError,
  RealDropboxAdapter,
  TokenEncryptionKeyring,
  decodeTokenEncryptionKey,
  encryptedTokenEnvelopeSchema,
  hashOAuthState,
  serializeEncryptedToken,
  validateDropboxRedirectUri,
  verifyAndParseDropboxWebhook,
  type DropboxAdapter,
  type DropboxWebhookPayload,
} from "@agng/dropbox";
import {
  CORPUS_JOB_BACKOFF,
  QUEUE_NAMES,
  cleanupJobSchema,
  parseServerEnv,
  syncJobSchema,
  type CleanupJob,
  type SyncJob,
} from "@agng/shared";

const OAUTH_KEY_VERSION = "v1";
const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
const MAX_SYNC_ROOTS_PER_REQUEST = 100;

export interface ProductionDropboxConfig {
  appBaseUrl: string;
  appKey: string;
  appSecret: string;
  redirectUri: string;
  accessType: "app_folder" | "full_dropbox";
  redisUrl: string;
  keyring: TokenEncryptionKeyring;
}

export interface DropboxOAuthStartResult {
  authorizationUrl: string;
  expiresAt: string;
}

export interface DropboxOAuthCompletionResult {
  connectionId: string;
  accountDisplayName: string;
  reconnected: boolean;
}

export interface DropboxDisconnectResult {
  disconnected: true;
  deleted: boolean;
  cleanupRequired: boolean;
  cleanupQueued: boolean;
  cleanupJobId?: string;
}

export interface DropboxWebhookResult {
  matchedRoots: number;
  enqueuedRuns: number;
}

export interface ManualDropboxSyncResult {
  matchedRoots: number;
  enqueuedRuns: number;
  runIds: string[];
}

interface SyncQueue {
  add(name: string, data: SyncJob, options: { jobId: string }): Promise<{ id?: string }>;
  close(): Promise<void>;
}

export type SyncQueueFactory = (redisUrl: string) => SyncQueue;

interface CleanupQueue {
  add(name: string, data: CleanupJob, options: { jobId: string }): Promise<{ id?: string }>;
  getJob?(id: string): Promise<
    | {
        id?: string;
        getState(): Promise<string>;
        retry(): Promise<void>;
        remove(): Promise<void>;
      }
    | undefined
  >;
  close(): Promise<void>;
}

export type CleanupQueueFactory = (redisUrl: string) => CleanupQueue;

export class DropboxServiceError extends Error {
  readonly expose = true;

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DropboxServiceError";
  }
}

export function getProductionDropboxConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ProductionDropboxConfig {
  const env = parseServerEnv(environment);
  if (env.MOCK_EXTERNAL_SERVICES) {
    throw new DropboxServiceError(404, "Production Dropbox integration is disabled in mock mode.");
  }
  const encodedKey = requireSetting(env.TOKEN_ENCRYPTION_KEY, "TOKEN_ENCRYPTION_KEY");
  const redirectUri = validateDropboxRedirectUri(
    requireSetting(env.DROPBOX_REDIRECT_URI, "DROPBOX_REDIRECT_URI"),
  );
  const expectedCallback = new URL("/api/dropbox/oauth/callback", env.APP_BASE_URL);
  if (redirectUri !== expectedCallback.toString()) {
    throw new DropboxServiceError(
      503,
      "DROPBOX_REDIRECT_URI must exactly match the application Dropbox callback route.",
    );
  }
  return {
    appBaseUrl: env.APP_BASE_URL,
    appKey: requireSetting(env.DROPBOX_APP_KEY, "DROPBOX_APP_KEY"),
    appSecret: requireSetting(env.DROPBOX_APP_SECRET, "DROPBOX_APP_SECRET"),
    redirectUri,
    accessType: env.DROPBOX_ACCESS_TYPE,
    redisUrl: requireSetting(env.REDIS_URL, "REDIS_URL"),
    keyring: new TokenEncryptionKeyring({
      activeVersion: OAUTH_KEY_VERSION,
      keys: { [OAUTH_KEY_VERSION]: decodeTokenEncryptionKey(encodedKey) },
    }),
  };
}

export async function startDropboxOAuth(input: {
  db: Database;
  tenantId: string;
  userId: string;
  config: ProductionDropboxConfig;
  now?: Date;
}): Promise<DropboxOAuthStartResult> {
  const adapter = createOAuthAdapter(input.config);
  const transaction = await adapter.beginOAuth();
  const stateRecordId = randomUUID();
  const encryptedVerifier = input.config.keyring.encrypt(transaction.codeVerifier, {
    tenantId: input.tenantId,
    connectionId: stateRecordId,
  });
  const expiresAt = new Date(transaction.expiresAt);
  if (Number.isNaN(expiresAt.valueOf())) {
    throw new DropboxServiceError(502, "Dropbox returned an invalid OAuth transaction expiry.");
  }

  await input.db.transaction(async (transactionDb) => {
    await transactionDb
      .delete(dropboxOauthStates)
      .where(
        and(
          eq(dropboxOauthStates.tenantId, input.tenantId),
          lt(dropboxOauthStates.expiresAt, input.now ?? new Date()),
        ),
      );
    await transactionDb.insert(dropboxOauthStates).values({
      id: stateRecordId,
      tenantId: input.tenantId,
      userId: input.userId,
      stateHash: transaction.stateHash,
      encryptedPkceVerifier: serializeEncryptedToken(encryptedVerifier),
      tokenKeyVersion: encryptedVerifier.keyVersion,
      redirectUri: input.config.redirectUri,
      expiresAt,
      createdAt: input.now ?? new Date(),
    });
    await transactionDb.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "dropbox.oauth.started",
      resourceType: "dropbox_oauth_state",
      resourceId: stateRecordId,
      details: {
        accessType: input.config.accessType,
        expiresAt: expiresAt.toISOString(),
      },
    });
  });

  return {
    authorizationUrl: transaction.authorizationUrl,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function completeDropboxOAuth(input: {
  db: Database;
  tenantId: string;
  userId: string;
  code: string;
  state: string;
  requestUrl: string;
  config: ProductionDropboxConfig;
  now?: Date;
}): Promise<DropboxOAuthCompletionResult> {
  const now = input.now ?? new Date();
  assertExactDropboxCallbackUrl(input.requestUrl, input.config.redirectUri);
  const stateRecord = await claimDropboxOAuthState({
    db: input.db,
    tenantId: input.tenantId,
    userId: input.userId,
    state: input.state,
    now,
  });
  if (stateRecord.redirectUri !== input.config.redirectUri) {
    throw new OAuthStateError();
  }
  const verifierEnvelope = parseStoredTokenEnvelope(
    stateRecord.encryptedPkceVerifier,
    stateRecord.tokenKeyVersion,
  );
  const codeVerifier = input.config.keyring.decrypt(verifierEnvelope, {
    tenantId: input.tenantId,
    connectionId: stateRecord.id,
  });
  const oauthAdapter = createOAuthAdapter(input.config);
  const tokenSet = await oauthAdapter.exchangeOAuthCode({
    code: input.code,
    codeVerifier,
    receivedState: input.state,
    expectedStateHash: stateRecord.stateHash,
    stateExpiresAt: stateRecord.expiresAt.toISOString(),
  });
  const grantedScopes = resolveGrantedScopes(tokenSet.scopes);
  const tokenAdapter = createTokenAdapter(input.config, {
    accessToken: tokenSet.accessToken,
    refreshToken: tokenSet.refreshToken,
    accessTokenExpiresAt: new Date(tokenSet.accessTokenExpiresAt),
  });
  const account = await tokenAdapter.getCurrentAccount();
  if (account.accountId !== tokenSet.accountId || account.disabled === true) {
    await revokeBestEffort(tokenAdapter);
    throw new DropboxServiceError(403, "Dropbox returned an unavailable account.");
  }

  try {
    return await input.db.transaction(async (transactionDb) => {
      let [existing] = await transactionDb
        .select({ id: dropboxConnections.id, status: dropboxConnections.status })
        .from(dropboxConnections)
        .where(
          and(
            eq(dropboxConnections.tenantId, input.tenantId),
            eq(dropboxConnections.dropboxAccountId, account.accountId),
          ),
        )
        .limit(1);
      if (existing?.status === "deleting") {
        throw new DropboxServiceError(
          409,
          "Dropbox data deletion is still in progress. Reconnect after it completes.",
        );
      }
      let reconnected = existing !== undefined;
      let connectionId = existing?.id ?? randomUUID();
      let encryptedToken = input.config.keyring.encrypt(tokenSet.refreshToken, {
        tenantId: input.tenantId,
        connectionId,
      });

      if (existing === undefined) {
        const [inserted] = await transactionDb
          .insert(dropboxConnections)
          .values({
            id: connectionId,
            tenantId: input.tenantId,
            connectedByUserId: input.userId,
            dropboxAccountId: account.accountId,
            accountDisplayName: account.displayName,
            accountEmail: account.email,
            accessType: input.config.accessType,
            encryptedRefreshToken: serializeEncryptedToken(encryptedToken),
            tokenKeyVersion: encryptedToken.keyVersion,
            grantedScopes,
            status: "active",
            tokenExpiresAt: new Date(tokenSet.accessTokenExpiresAt),
            lastRefreshedAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({
            target: [dropboxConnections.tenantId, dropboxConnections.dropboxAccountId],
          })
          .returning({ id: dropboxConnections.id });
        if (inserted === undefined) {
          [existing] = await transactionDb
            .select({ id: dropboxConnections.id, status: dropboxConnections.status })
            .from(dropboxConnections)
            .where(
              and(
                eq(dropboxConnections.tenantId, input.tenantId),
                eq(dropboxConnections.dropboxAccountId, account.accountId),
              ),
            )
            .limit(1);
          if (existing === undefined) {
            throw new DropboxServiceError(409, "The Dropbox connection changed concurrently.");
          }
          if (existing.status === "deleting") {
            throw new DropboxServiceError(
              409,
              "Dropbox data deletion is still in progress. Reconnect after it completes.",
            );
          }
          reconnected = true;
          connectionId = existing.id;
          encryptedToken = input.config.keyring.encrypt(tokenSet.refreshToken, {
            tenantId: input.tenantId,
            connectionId,
          });
        }
      }

      if (existing !== undefined) {
        const updated = await transactionDb
          .update(dropboxConnections)
          .set({
            connectedByUserId: input.userId,
            accountDisplayName: account.displayName,
            accountEmail: account.email,
            accessType: input.config.accessType,
            encryptedRefreshToken: serializeEncryptedToken(encryptedToken),
            tokenKeyVersion: encryptedToken.keyVersion,
            grantedScopes,
            status: "active",
            tokenExpiresAt: new Date(tokenSet.accessTokenExpiresAt),
            lastRefreshedAt: now,
            lastErrorCode: null,
            disconnectedAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(dropboxConnections.tenantId, input.tenantId),
              eq(dropboxConnections.id, connectionId),
              ne(dropboxConnections.status, "deleting"),
            ),
          )
          .returning({ id: dropboxConnections.id });
        if (updated.length !== 1) {
          throw new DropboxServiceError(
            409,
            "Dropbox data deletion started before reconnection could complete.",
          );
        }
      }

      await transactionDb
        .delete(dropboxOauthStates)
        .where(
          and(
            eq(dropboxOauthStates.tenantId, input.tenantId),
            eq(dropboxOauthStates.id, stateRecord.id),
          ),
        );
      await transactionDb.insert(auditEvents).values({
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: reconnected ? "dropbox.connection.reconnected" : "dropbox.connection.connected",
        resourceType: "dropbox_connection",
        resourceId: connectionId,
        details: {
          accessType: input.config.accessType,
          grantedScopes,
        },
      });
      return {
        connectionId,
        accountDisplayName: account.displayName,
        reconnected,
      };
    });
  } catch (error) {
    await revokeBestEffort(tokenAdapter);
    throw error;
  }
}

export async function cancelDropboxOAuth(input: {
  db: Database;
  tenantId: string;
  userId: string;
  state: string;
  requestUrl: string;
  config: ProductionDropboxConfig;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  assertExactDropboxCallbackUrl(input.requestUrl, input.config.redirectUri);
  const stateRecord = await claimDropboxOAuthState({
    db: input.db,
    tenantId: input.tenantId,
    userId: input.userId,
    state: input.state,
    now,
  });
  if (stateRecord.redirectUri !== input.config.redirectUri) throw new OAuthStateError();
  await input.db.transaction(async (transactionDb) => {
    await transactionDb
      .delete(dropboxOauthStates)
      .where(
        and(
          eq(dropboxOauthStates.tenantId, input.tenantId),
          eq(dropboxOauthStates.id, stateRecord.id),
        ),
      );
    await transactionDb.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "dropbox.oauth.cancelled",
      resourceType: "dropbox_oauth_state",
      resourceId: stateRecord.id,
      details: {},
    });
  });
}

export async function disconnectDropbox(input: {
  db: Database;
  tenantId: string;
  userId: string;
  connectionId?: string;
  deleteData: boolean;
  config: ProductionDropboxConfig;
  now?: Date;
  cleanupQueueFactory?: CleanupQueueFactory;
}): Promise<DropboxDisconnectResult> {
  const now = input.now ?? new Date();
  const conditions = [eq(dropboxConnections.tenantId, input.tenantId)];
  if (!input.deleteData) conditions.push(ne(dropboxConnections.status, "revoked"));
  if (input.connectionId !== undefined) {
    conditions.push(eq(dropboxConnections.id, input.connectionId));
  }
  const connections = await input.db
    .select({
      id: dropboxConnections.id,
      encryptedRefreshToken: dropboxConnections.encryptedRefreshToken,
      tokenKeyVersion: dropboxConnections.tokenKeyVersion,
      status: dropboxConnections.status,
    })
    .from(dropboxConnections)
    .where(and(...conditions))
    .limit(2);
  const [connection] = connections;
  if (connection === undefined) {
    throw new DropboxServiceError(404, "No active Dropbox connection was found.");
  }
  if (connections.length > 1) {
    throw new DropboxServiceError(409, "Choose the Dropbox connection to disconnect.");
  }
  if (connection.status !== "revoked" && connection.status !== "deleting") {
    const storedToken = parseStoredTokenEnvelope(
      connection.encryptedRefreshToken,
      connection.tokenKeyVersion,
    );
    const refreshToken = input.config.keyring.decrypt(storedToken, {
      tenantId: input.tenantId,
      connectionId: connection.id,
    });
    const adapter = createTokenAdapter(input.config, { refreshToken });
    try {
      await adapter.revoke();
    } catch (error) {
      if (
        !(error instanceof DropboxAdapterError) ||
        (error.code !== "authentication_required" && error.code !== "revoked")
      ) {
        throw error;
      }
    }
  }

  const cleanupRequired = input.deleteData;
  const cleanupIdempotencyKey = cleanupRequired
    ? connectionCleanupIdempotencyKey(input.tenantId, connection.id)
    : undefined;
  const sourceRoots = await input.db
    .select({ id: corpusRoots.id })
    .from(corpusRoots)
    .where(
      and(eq(corpusRoots.tenantId, input.tenantId), eq(corpusRoots.connectionId, connection.id)),
    );
  const destinationRoots = await input.db
    .select({ id: outputRoots.id })
    .from(outputRoots)
    .where(
      and(eq(outputRoots.tenantId, input.tenantId), eq(outputRoots.connectionId, connection.id)),
    );
  const sourceRootIds = sourceRoots.map((root) => root.id);
  const outputRootIds = destinationRoots.map((root) => root.id);
  const synthesisSourceRows =
    !cleanupRequired || sourceRootIds.length === 0
      ? []
      : await input.db
          .select({ runId: synthesisSources.synthesisRunId })
          .from(synthesisSources)
          .where(
            and(
              eq(synthesisSources.tenantId, input.tenantId),
              inArray(synthesisSources.corpusRootId, sourceRootIds),
            ),
          );
  const sourceSynthesisRunIds = [...new Set(synthesisSourceRows.map((source) => source.runId))];
  const revokedEnvelope = input.config.keyring.encrypt(`revoked-${randomUUID()}`, {
    tenantId: input.tenantId,
    connectionId: connection.id,
  });

  await input.db.transaction(async (transactionDb) => {
    await transactionDb
      .update(dropboxConnections)
      .set({
        encryptedRefreshToken: serializeEncryptedToken(revokedEnvelope),
        tokenKeyVersion: revokedEnvelope.keyVersion,
        status: input.deleteData ? "deleting" : "revoked",
        tokenExpiresAt: null,
        lastErrorCode: null,
        disconnectedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(dropboxConnections.tenantId, input.tenantId),
          eq(dropboxConnections.id, connection.id),
        ),
      );
    if (input.deleteData) {
      if (sourceRootIds.length > 0) {
        await transactionDb
          .update(corpusRoots)
          .set({ status: "paused", updatedAt: now })
          .where(
            and(eq(corpusRoots.tenantId, input.tenantId), inArray(corpusRoots.id, sourceRootIds)),
          );
        await transactionDb
          .update(syncRuns)
          .set({ cancelRequestedAt: now })
          .where(
            and(
              eq(syncRuns.tenantId, input.tenantId),
              inArray(syncRuns.corpusRootId, sourceRootIds),
              inArray(syncRuns.status, ["queued", "running"]),
            ),
          );
      }
      if (outputRootIds.length > 0) {
        await transactionDb
          .update(outputRoots)
          .set({ status: "paused", updatedAt: now })
          .where(
            and(eq(outputRoots.tenantId, input.tenantId), inArray(outputRoots.id, outputRootIds)),
          );
      }
      if (sourceRootIds.length > 0 || outputRootIds.length > 0) {
        const runConditions = [
          ...(sourceRootIds.length > 0 ? [inArray(synthesisRuns.corpusRootId, sourceRootIds)] : []),
          ...(outputRootIds.length > 0 ? [inArray(synthesisRuns.outputRootId, outputRootIds)] : []),
          ...(sourceSynthesisRunIds.length > 0
            ? [inArray(synthesisRuns.id, sourceSynthesisRunIds)]
            : []),
        ];
        await transactionDb
          .update(synthesisRuns)
          .set({ cancelRequestedAt: now })
          .where(
            and(
              eq(synthesisRuns.tenantId, input.tenantId),
              runConditions.length === 1 ? runConditions[0] : or(...runConditions),
              inArray(synthesisRuns.status, ["queued", "running", "awaiting_approval", "approved"]),
            ),
          );
      }
    }
    await transactionDb.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: cleanupRequired
        ? "dropbox.connection.deletion_deferred"
        : "dropbox.connection.disconnected",
      resourceType: "dropbox_connection",
      resourceId: connection.id,
      details: { cleanupRequired },
    });
    if (cleanupIdempotencyKey) {
      await transactionDb
        .insert(cleanupRuns)
        .values({
          tenantId: input.tenantId,
          connectionId: connection.id,
          requestedByUserId: input.userId,
          status: "queued",
          idempotencyKey: cleanupIdempotencyKey,
        })
        .onConflictDoNothing({ target: [cleanupRuns.tenantId, cleanupRuns.idempotencyKey] });
    }
  });
  let cleanupJobId: string | undefined;
  if (cleanupRequired) {
    const idempotencyKey = cleanupIdempotencyKey as string;
    const job = cleanupJobSchema.parse({
      kind: "cleanup_hosted_data",
      tenantId: input.tenantId,
      requestedByUserId: input.userId,
      idempotencyKey,
      connectionId: connection.id,
    });
    const queue = (input.cleanupQueueFactory ?? createCleanupQueue)(input.config.redisUrl);
    try {
      const existingJob = await queue.getJob?.(idempotencyKey);
      let queued: { id?: string };
      if (existingJob) {
        const state = await existingJob.getState();
        if (state === "failed") {
          await existingJob.retry();
          queued = { id: existingJob.id ?? idempotencyKey };
        } else if (state === "completed") {
          await existingJob.remove();
          queued = await queue.add(job.kind, job, { jobId: idempotencyKey });
        } else {
          queued = { id: existingJob.id ?? idempotencyKey };
        }
      } else {
        queued = await queue.add(job.kind, job, { jobId: idempotencyKey });
      }
      if (!queued.id) {
        throw new DropboxServiceError(503, "The cleanup queue returned no job identifier.");
      }
      cleanupJobId = queued.id;
      await input.db
        .update(cleanupRuns)
        .set({ queueJobId: cleanupJobId, status: "queued", errorCode: null, errorMessage: null })
        .where(
          and(
            eq(cleanupRuns.tenantId, input.tenantId),
            eq(cleanupRuns.idempotencyKey, idempotencyKey),
          ),
        );
    } catch (error) {
      await input.db
        .update(cleanupRuns)
        .set({
          status: "failed",
          errorCode: "queue_failed",
          errorMessage: "Integration-data deletion could not be queued.",
          finishedAt: new Date(),
        })
        .where(
          and(
            eq(cleanupRuns.tenantId, input.tenantId),
            eq(cleanupRuns.idempotencyKey, idempotencyKey),
          ),
        );
      throw error;
    } finally {
      await queue.close();
    }
  }
  return {
    disconnected: true,
    deleted: false,
    cleanupRequired,
    cleanupQueued: cleanupJobId !== undefined,
    ...(cleanupJobId === undefined ? {} : { cleanupJobId }),
  };
}

export function connectionCleanupIdempotencyKey(tenantId: string, connectionId: string): string {
  return `dc-${createHash("sha256").update(`${tenantId}\u0000${connectionId}`).digest("hex")}`;
}

/**
 * Resolve a server-only Dropbox adapter for one active, tenant-owned connection.
 * The decrypted refresh token remains inside this function and the SDK instance;
 * callers receive no credential material.
 */
export async function getTenantDropboxAdapter(input: {
  db: Database;
  tenantId: string;
  connectionId: string;
  config: ProductionDropboxConfig;
}): Promise<DropboxAdapter> {
  const [connection] = await input.db
    .select({
      id: dropboxConnections.id,
      encryptedRefreshToken: dropboxConnections.encryptedRefreshToken,
      tokenKeyVersion: dropboxConnections.tokenKeyVersion,
    })
    .from(dropboxConnections)
    .where(
      and(
        eq(dropboxConnections.tenantId, input.tenantId),
        eq(dropboxConnections.id, input.connectionId),
        eq(dropboxConnections.status, "active"),
      ),
    )
    .limit(1);
  if (connection === undefined) {
    throw new DropboxServiceError(404, "The active Dropbox connection was not found.");
  }
  const storedToken = parseStoredTokenEnvelope(
    connection.encryptedRefreshToken,
    connection.tokenKeyVersion,
  );
  const refreshToken = input.config.keyring.decrypt(storedToken, {
    tenantId: input.tenantId,
    connectionId: connection.id,
  });
  return createTokenAdapter(input.config, { refreshToken });
}

export function authenticateDropboxWebhook(input: {
  rawBody: Uint8Array;
  signature: string | null;
  config: ProductionDropboxConfig;
}): DropboxWebhookPayload {
  return verifyAndParseDropboxWebhook({
    rawBody: input.rawBody,
    signature: input.signature,
    appSecret: input.config.appSecret,
  });
}

export async function enqueueDropboxWebhookSyncs(input: {
  db: Database;
  payload: DropboxWebhookPayload;
  config: ProductionDropboxConfig;
  now?: Date;
  queueFactory?: SyncQueueFactory;
}): Promise<DropboxWebhookResult> {
  const accountIds = [...new Set(input.payload.list_folder.accounts)];
  if (accountIds.length === 0) return { matchedRoots: 0, enqueuedRuns: 0 };
  const roots = await input.db
    .select({
      id: corpusRoots.id,
      tenantId: corpusRoots.tenantId,
      connectionId: corpusRoots.connectionId,
      requestedByUserId: dropboxConnections.connectedByUserId,
      cursor: syncCursors.cursor,
    })
    .from(corpusRoots)
    .innerJoin(
      dropboxConnections,
      and(
        eq(dropboxConnections.tenantId, corpusRoots.tenantId),
        eq(dropboxConnections.id, corpusRoots.connectionId),
      ),
    )
    .leftJoin(
      syncCursors,
      and(
        eq(syncCursors.tenantId, corpusRoots.tenantId),
        eq(syncCursors.corpusRootId, corpusRoots.id),
      ),
    )
    .where(
      and(
        inArray(dropboxConnections.dropboxAccountId, accountIds),
        eq(dropboxConnections.status, "active"),
        eq(corpusRoots.status, "active"),
      ),
    );
  if (roots.length > MAX_SYNC_ROOTS_PER_REQUEST) {
    throw new DropboxServiceError(503, "The Dropbox webhook matched too many corpus roots.");
  }
  if (roots.length === 0) return { matchedRoots: 0, enqueuedRuns: 0 };

  const now = input.now ?? new Date();
  const queue = (input.queueFactory ?? createSyncQueue)(input.config.redisUrl);
  let enqueuedRuns = 0;
  try {
    for (const root of roots) {
      const idempotencyKey = webhookSyncIdempotencyKey(root.id, root.cursor);
      const [inserted] = await input.db
        .insert(syncRuns)
        .values({
          tenantId: root.tenantId,
          corpusRootId: root.id,
          requestedByUserId: root.requestedByUserId,
          trigger: "webhook",
          status: "queued",
          idempotencyKey,
          requestedAt: now,
        })
        .onConflictDoNothing({
          target: [syncRuns.tenantId, syncRuns.idempotencyKey],
        })
        .returning({ id: syncRuns.id, status: syncRuns.status });
      const run =
        inserted ??
        (
          await input.db
            .select({ id: syncRuns.id, status: syncRuns.status })
            .from(syncRuns)
            .where(
              and(
                eq(syncRuns.tenantId, root.tenantId),
                eq(syncRuns.idempotencyKey, idempotencyKey),
              ),
            )
            .limit(1)
        )[0];
      if (run === undefined || (run.status !== "queued" && run.status !== "running")) continue;
      const job = syncJobSchema.parse({
        kind: "sync_corpus",
        tenantId: root.tenantId,
        requestedByUserId: root.requestedByUserId,
        idempotencyKey,
        corpusRootId: root.id,
        dropboxConnectionId: root.connectionId,
        mode: "incremental",
      });
      const queued = await queue.add(job.kind, job, { jobId: idempotencyKey });
      if (!queued.id)
        throw new DropboxServiceError(503, "The sync queue returned no job identifier.");
      await input.db
        .update(syncRuns)
        .set({ queueJobId: queued.id })
        .where(and(eq(syncRuns.tenantId, root.tenantId), eq(syncRuns.id, run.id)));
      await input.db.insert(auditEvents).values({
        tenantId: root.tenantId,
        action: "dropbox.webhook.sync_requested",
        resourceType: "sync_run",
        resourceId: run.id,
        details: {
          corpusRootId: root.id,
          duplicateSignal: inserted === undefined,
        },
      });
      enqueuedRuns += inserted === undefined ? 0 : 1;
    }
  } finally {
    await queue.close();
  }
  return { matchedRoots: roots.length, enqueuedRuns };
}

export async function enqueueManualDropboxSyncs(input: {
  db: Database;
  tenantId: string;
  userId: string;
  requestKey: string;
  config: ProductionDropboxConfig;
  now?: Date;
  queueFactory?: SyncQueueFactory;
}): Promise<ManualDropboxSyncResult> {
  const requestKey = validateManualSyncRequestKey(input.requestKey);
  const roots = await input.db
    .select({
      id: corpusRoots.id,
      tenantId: corpusRoots.tenantId,
      connectionId: corpusRoots.connectionId,
      cursorId: syncCursors.id,
    })
    .from(corpusRoots)
    .innerJoin(
      dropboxConnections,
      and(
        eq(dropboxConnections.tenantId, corpusRoots.tenantId),
        eq(dropboxConnections.id, corpusRoots.connectionId),
      ),
    )
    .leftJoin(
      syncCursors,
      and(
        eq(syncCursors.tenantId, corpusRoots.tenantId),
        eq(syncCursors.corpusRootId, corpusRoots.id),
      ),
    )
    .where(
      and(
        eq(corpusRoots.tenantId, input.tenantId),
        eq(corpusRoots.status, "active"),
        eq(dropboxConnections.status, "active"),
      ),
    );
  if (roots.length > MAX_SYNC_ROOTS_PER_REQUEST) {
    throw new DropboxServiceError(
      413,
      "The workspace has too many active corpus roots to sync at once.",
    );
  }
  if (roots.length === 0) return { matchedRoots: 0, enqueuedRuns: 0, runIds: [] };

  const now = input.now ?? new Date();
  const queue = (input.queueFactory ?? createSyncQueue)(input.config.redisUrl);
  const runIds: string[] = [];
  let enqueuedRuns = 0;
  try {
    for (const root of roots) {
      const idempotencyKey = manualSyncIdempotencyKey(root.id, requestKey);
      const [inserted] = await input.db
        .insert(syncRuns)
        .values({
          tenantId: input.tenantId,
          corpusRootId: root.id,
          requestedByUserId: input.userId,
          trigger: "manual",
          status: "queued",
          idempotencyKey,
          requestedAt: now,
        })
        .onConflictDoNothing({
          target: [syncRuns.tenantId, syncRuns.idempotencyKey],
        })
        .returning({ id: syncRuns.id, status: syncRuns.status });
      const run =
        inserted ??
        (
          await input.db
            .select({ id: syncRuns.id, status: syncRuns.status })
            .from(syncRuns)
            .where(
              and(
                eq(syncRuns.tenantId, input.tenantId),
                eq(syncRuns.idempotencyKey, idempotencyKey),
              ),
            )
            .limit(1)
        )[0];
      if (run === undefined || (run.status !== "queued" && run.status !== "running")) continue;
      const job = syncJobSchema.parse({
        kind: "sync_corpus",
        tenantId: input.tenantId,
        requestedByUserId: input.userId,
        idempotencyKey,
        corpusRootId: root.id,
        dropboxConnectionId: root.connectionId,
        mode: root.cursorId === null ? "initial" : "incremental",
      });
      const queued = await queue.add(job.kind, job, { jobId: idempotencyKey });
      if (!queued.id)
        throw new DropboxServiceError(503, "The sync queue returned no job identifier.");
      await input.db
        .update(syncRuns)
        .set({ queueJobId: queued.id })
        .where(and(eq(syncRuns.tenantId, input.tenantId), eq(syncRuns.id, run.id)));
      await input.db.insert(auditEvents).values({
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: "dropbox.sync.requested",
        resourceType: "sync_run",
        resourceId: run.id,
        details: {
          corpusRootId: root.id,
          mode: job.mode,
          duplicateRequest: inserted === undefined,
        },
      });
      runIds.push(run.id);
      enqueuedRuns += inserted === undefined ? 0 : 1;
    }
  } finally {
    await queue.close();
  }
  return { matchedRoots: roots.length, enqueuedRuns, runIds };
}

export async function readBoundedDropboxWebhookBody(request: Request): Promise<Uint8Array> {
  return readBoundedRequestBody(request, MAX_WEBHOOK_BODY_BYTES);
}

export async function readBoundedRequestBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_WEBHOOK_BODY_BYTES) {
    throw new DropboxServiceError(500, "The request body limit is invalid.");
  }
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxBytes) {
      throw new DropboxServiceError(413, "The request body exceeds the size limit.");
    }
  }
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    let item = await reader.read();
    while (!item.done) {
      bytes += item.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new DropboxServiceError(413, "The request body exceeds the size limit.");
      }
      chunks.push(item.value);
      item = await reader.read();
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function assertExactDropboxCallbackUrl(
  requestUrl: string,
  configuredRedirectUri: string,
): void {
  const actual = new URL(requestUrl);
  const expected = new URL(configuredRedirectUri);
  if (
    expected.search !== "" ||
    expected.hash !== "" ||
    actual.username !== "" ||
    actual.password !== "" ||
    actual.origin !== expected.origin ||
    actual.pathname !== expected.pathname
  ) {
    throw new DropboxServiceError(
      400,
      "The Dropbox OAuth callback URI does not match configuration.",
    );
  }
}

export function resolveGrantedScopes(scopes: readonly string[]): string[] {
  if (scopes.length === 0) return [...DROPBOX_REQUIRED_SCOPES];
  const grants = new Set(scopes);
  for (const required of DROPBOX_REQUIRED_SCOPES) {
    if (!grants.has(required)) {
      throw new DropboxServiceError(
        403,
        "Dropbox did not grant every required least-privilege scope.",
      );
    }
  }
  return [...grants].sort();
}

export function webhookSyncIdempotencyKey(
  corpusRootId: string,
  currentCursor: string | null,
): string {
  return `wh-${createHash("sha256")
    .update(`${corpusRootId}\u0000${currentCursor ?? "initial"}`)
    .digest("hex")}`;
}

export function manualSyncIdempotencyKey(corpusRootId: string, requestKey: string): string {
  const normalizedRequestKey = validateManualSyncRequestKey(requestKey);
  return `ms-${createHash("sha256")
    .update(`${corpusRootId}\u0000${normalizedRequestKey}`)
    .digest("hex")}`;
}

async function claimDropboxOAuthState(input: {
  db: Database;
  tenantId: string;
  userId: string;
  state: string;
  now: Date;
}) {
  let stateHash: string;
  try {
    stateHash = hashOAuthState(input.state);
  } catch {
    throw new OAuthStateError();
  }
  return input.db.transaction(async (transactionDb) => {
    const [record] = await transactionDb
      .select()
      .from(dropboxOauthStates)
      .where(
        and(
          eq(dropboxOauthStates.tenantId, input.tenantId),
          eq(dropboxOauthStates.userId, input.userId),
          eq(dropboxOauthStates.stateHash, stateHash),
          isNull(dropboxOauthStates.consumedAt),
          gt(dropboxOauthStates.expiresAt, input.now),
        ),
      )
      .limit(1);
    if (record === undefined) throw new OAuthStateError();
    const [claimed] = await transactionDb
      .update(dropboxOauthStates)
      .set({ consumedAt: input.now })
      .where(
        and(
          eq(dropboxOauthStates.tenantId, input.tenantId),
          eq(dropboxOauthStates.id, record.id),
          isNull(dropboxOauthStates.consumedAt),
        ),
      )
      .returning({ id: dropboxOauthStates.id });
    if (claimed === undefined) throw new OAuthStateError();
    return record;
  });
}

function createOAuthAdapter(config: ProductionDropboxConfig): RealDropboxAdapter {
  return new RealDropboxAdapter({
    appKey: config.appKey,
    appSecret: config.appSecret,
    redirectUri: config.redirectUri,
  });
}

function createTokenAdapter(
  config: ProductionDropboxConfig,
  token: { accessToken?: string; refreshToken: string; accessTokenExpiresAt?: Date },
): RealDropboxAdapter {
  return new RealDropboxAdapter({
    appKey: config.appKey,
    appSecret: config.appSecret,
    redirectUri: config.redirectUri,
    refreshToken: token.refreshToken,
    ...(token.accessToken === undefined ? {} : { accessToken: token.accessToken }),
    ...(token.accessTokenExpiresAt === undefined
      ? {}
      : { accessTokenExpiresAt: token.accessTokenExpiresAt }),
  });
}

function createSyncQueue(redisUrl: string): SyncQueue {
  return new Queue<SyncJob>(QUEUE_NAMES.corpus, {
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
    defaultJobOptions: {
      attempts: 5,
      backoff: CORPUS_JOB_BACKOFF,
      removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5_000 },
      removeOnFail: false,
    },
  });
}

function createCleanupQueue(redisUrl: string): CleanupQueue {
  return new Queue<CleanupJob>(QUEUE_NAMES.corpus, {
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
    defaultJobOptions: {
      attempts: 5,
      backoff: CORPUS_JOB_BACKOFF,
      removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5_000 },
      removeOnFail: false,
    },
  });
}

function validateManualSyncRequestKey(value: string): string {
  if (!/^[A-Za-z0-9._-]{16,160}$/u.test(value)) {
    throw new DropboxServiceError(400, "The sync idempotency key is invalid.");
  }
  return value;
}

async function revokeBestEffort(adapter: RealDropboxAdapter): Promise<void> {
  try {
    await adapter.revoke();
  } catch {
    // The original failure is more useful, and no token is retained locally.
  }
}

function requireSetting(value: string | undefined, name: string): string {
  if (!value) throw new DropboxServiceError(503, `${name} is required for Dropbox integration.`);
  return value;
}

function parseStoredTokenEnvelope(serialized: string, expectedKeyVersion: string) {
  try {
    const envelope = encryptedTokenEnvelopeSchema.parse(JSON.parse(serialized) as unknown);
    if (envelope.keyVersion !== expectedKeyVersion) {
      throw new Error("key version mismatch");
    }
    return envelope;
  } catch {
    throw new DropboxServiceError(500, "The encrypted Dropbox credential metadata is invalid.");
  }
}
