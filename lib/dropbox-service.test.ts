import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { Database } from "@agng/db";
import { TokenEncryptionKeyring } from "@agng/dropbox";

import {
  DropboxServiceError,
  assertExactDropboxCallbackUrl,
  authenticateDropboxWebhook,
  connectionCleanupIdempotencyKey,
  disconnectDropbox,
  enqueueManualDropboxSyncs,
  getProductionDropboxConfig,
  manualSyncIdempotencyKey,
  readBoundedDropboxWebhookBody,
  resolveGrantedScopes,
  webhookSyncIdempotencyKey,
  type ProductionDropboxConfig,
} from "./dropbox-service";

describe("Dropbox HTTP service boundaries", () => {
  it("accepts only the exact configured callback origin and path", () => {
    expect(() =>
      assertExactDropboxCallbackUrl(
        "https://corpus.example/api/dropbox/oauth/callback?code=abc&state=def",
        "https://corpus.example/api/dropbox/oauth/callback",
      ),
    ).not.toThrow();
    expect(() =>
      assertExactDropboxCallbackUrl(
        "https://other.example/api/dropbox/oauth/callback?code=abc",
        "https://corpus.example/api/dropbox/oauth/callback",
      ),
    ).toThrow(DropboxServiceError);
    expect(() =>
      assertExactDropboxCallbackUrl(
        "https://corpus.example/api/dropbox/oauth/callback/extra?code=abc",
        "https://corpus.example/api/dropbox/oauth/callback",
      ),
    ).toThrow(DropboxServiceError);
    expect(() =>
      assertExactDropboxCallbackUrl(
        "https://corpus.example/api/dropbox/oauth/callback?code=abc",
        "https://corpus.example/api/dropbox/oauth/callback?fixed=true",
      ),
    ).toThrow(DropboxServiceError);
  });

  it("requires the deployed callback route in live configuration", () => {
    const environment = liveEnvironment();
    expect(getProductionDropboxConfig(environment).redirectUri).toBe(
      "https://corpus.example/api/dropbox/oauth/callback",
    );
    expect(() =>
      getProductionDropboxConfig({
        ...environment,
        DROPBOX_REDIRECT_URI: "https://corpus.example/api/dropbox/oauth/other",
      }),
    ).toThrow(DropboxServiceError);
  });

  it("requires all Dropbox scopes while accepting an omitted unchanged scope response", () => {
    expect(resolveGrantedScopes([])).toEqual([
      "account_info.read",
      "files.metadata.read",
      "files.content.read",
      "files.content.write",
    ]);
    expect(() => resolveGrantedScopes(["files.metadata.read"])).toThrow(DropboxServiceError);
    expect(
      resolveGrantedScopes([
        "files.content.write",
        "files.content.read",
        "files.metadata.read",
        "account_info.read",
      ]),
    ).toEqual([
      "account_info.read",
      "files.content.read",
      "files.content.write",
      "files.metadata.read",
    ]);
  });

  it("deduplicates webhook signals by the root's durable synchronization cursor", () => {
    const first = webhookSyncIdempotencyKey("root-a", "cursor-one");
    const duplicate = webhookSyncIdempotencyKey("root-a", "cursor-one");
    const next = webhookSyncIdempotencyKey("root-a", "cursor-two");
    const otherRoot = webhookSyncIdempotencyKey("root-b", "cursor-one");
    expect(first).toBe(duplicate);
    expect(first).not.toBe(next);
    expect(first).not.toBe(otherRoot);
    expect(first).toMatch(/^wh-[a-f0-9]{64}$/u);
  });

  it("builds queue-safe manual sync keys from the root and request identity", () => {
    const requestKey = "request_01J2T6D6EMX7S1W7P3GXKQACWA";
    const first = manualSyncIdempotencyKey("root-a", requestKey);
    expect(first).toBe(manualSyncIdempotencyKey("root-a", requestKey));
    expect(first).not.toBe(manualSyncIdempotencyKey("root-b", requestKey));
    expect(first).not.toBe(
      manualSyncIdempotencyKey("root-a", "request_01J2T6D6EMX7S1W7P3GXKQACWB"),
    );
    expect(first).toMatch(/^ms-[a-f0-9]{64}$/u);
    expect(() => manualSyncIdempotencyKey("root-a", "short")).toThrow(DropboxServiceError);
  });

  it("queues one tenant-scoped connection cleanup when deletion has hosted data", async () => {
    const queue = {
      add: vi.fn(async () => ({ id: "cleanup-job-1" })),
      close: vi.fn(async () => undefined),
    };
    const result = await disconnectDropbox({
      db: disconnectDatabaseWithHostedData(),
      tenantId: "tenant-a",
      userId: "user-a",
      connectionId: "connection-a",
      deleteData: true,
      config: testConfig(),
      now: new Date("2026-07-13T12:00:00.000Z"),
      cleanupQueueFactory: () => queue,
    });
    const idempotencyKey = connectionCleanupIdempotencyKey("tenant-a", "connection-a");
    expect(result).toEqual({
      disconnected: true,
      deleted: false,
      cleanupRequired: true,
      cleanupQueued: true,
      cleanupJobId: "cleanup-job-1",
    });
    expect(queue.add).toHaveBeenCalledWith(
      "cleanup_hosted_data",
      {
        kind: "cleanup_hosted_data",
        tenantId: "tenant-a",
        requestedByUserId: "user-a",
        idempotencyKey,
        connectionId: "connection-a",
      },
      { jobId: idempotencyKey },
    );
    expect(queue.close).toHaveBeenCalledOnce();
  });

  it("persists and enqueues one initial manual sync per active root", async () => {
    const queue = {
      add: vi.fn(async () => ({ id: "queue-job-1" })),
      close: vi.fn(async () => undefined),
    };
    const database = manualSyncDatabase();
    const result = await enqueueManualDropboxSyncs({
      db: database,
      tenantId: "tenant-a",
      userId: "user-a",
      requestKey: "request_01J2T6D6EMX7S1W7P3GXKQACWA",
      config: testConfig(),
      now: new Date("2026-07-13T12:00:00.000Z"),
      queueFactory: () => queue,
    });
    expect(result).toEqual({
      matchedRoots: 1,
      enqueuedRuns: 1,
      runIds: ["run-a"],
    });
    expect(queue.add).toHaveBeenCalledWith(
      "sync_corpus",
      expect.objectContaining({
        tenantId: "tenant-a",
        corpusRootId: "root-a",
        dropboxConnectionId: "connection-a",
        mode: "initial",
      }),
      expect.objectContaining({ jobId: expect.stringMatching(/^ms-[a-f0-9]{64}$/u) }),
    );
    expect(queue.close).toHaveBeenCalledOnce();
  });

  it("authenticates the exact raw webhook bytes", () => {
    const config = testConfig();
    const rawBody = new TextEncoder().encode(
      JSON.stringify({ list_folder: { accounts: ["dbid:account"] } }),
    );
    const signature = createHmac("sha256", config.appSecret).update(rawBody).digest("hex");
    expect(authenticateDropboxWebhook({ rawBody, signature, config })).toEqual({
      list_folder: { accounts: ["dbid:account"] },
    });
    expect(() =>
      authenticateDropboxWebhook({ rawBody, signature: "0".repeat(64), config }),
    ).toThrow();
  });

  it("bounds webhook request bodies before and during streaming", async () => {
    const request = new Request("https://corpus.example/api/dropbox/webhook", {
      method: "POST",
      body: "authenticated bytes",
    });
    expect(new TextDecoder().decode(await readBoundedDropboxWebhookBody(request))).toBe(
      "authenticated bytes",
    );
    const oversized = new Request("https://corpus.example/api/dropbox/webhook", {
      method: "POST",
      headers: { "content-length": "1048577" },
      body: "x",
    });
    await expect(readBoundedDropboxWebhookBody(oversized)).rejects.toMatchObject({ status: 413 });
    const oversizedStream = new Request("https://corpus.example/api/dropbox/webhook", {
      method: "POST",
      body: new Uint8Array(1_048_577),
    });
    await expect(readBoundedDropboxWebhookBody(oversizedStream)).rejects.toMatchObject({
      status: 413,
    });
  });
});

function liveEnvironment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    APP_BASE_URL: "https://corpus.example",
    AUTH_SECRET: "test-auth-secret-with-at-least-32-bytes",
    DATABASE_URL: "postgresql://agng:agng@localhost:5432/agng",
    REDIS_URL: "redis://localhost:6379",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    OPENAI_API_KEY: "test-only-not-a-live-key",
    OPENAI_MODEL: "gpt-test",
    DROPBOX_APP_KEY: "test-app-key",
    DROPBOX_APP_SECRET: "test-app-secret",
    DROPBOX_REDIRECT_URI: "https://corpus.example/api/dropbox/oauth/callback",
    DROPBOX_ACCESS_TYPE: "app_folder",
    MOCK_EXTERNAL_SERVICES: "false",
    LOG_LEVEL: "error",
  };
}

function manualSyncDatabase(): Database {
  let insertCount = 0;
  const database = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          leftJoin: vi.fn(() => ({
            where: vi.fn(async () => [
              {
                id: "root-a",
                tenantId: "tenant-a",
                connectionId: "connection-a",
                cursorId: null,
              },
            ]),
          })),
        })),
      })),
    })),
    insert: vi.fn(() => {
      insertCount += 1;
      if (insertCount === 1) {
        return {
          values: vi.fn(() => ({
            onConflictDoNothing: vi.fn(() => ({
              returning: vi.fn(async () => [{ id: "run-a", status: "queued" }]),
            })),
          })),
        };
      }
      return { values: vi.fn(async () => undefined) };
    }),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    })),
  };
  return database as unknown as Database;
}

function disconnectDatabaseWithHostedData(): Database {
  let selectCount = 0;
  const transactionDatabase = {
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({ onConflictDoNothing: vi.fn(async () => undefined) })),
    })),
  };
  const database = {
    select: vi.fn(() => {
      selectCount += 1;
      if (selectCount === 1) {
        return {
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [
                {
                  id: "connection-a",
                  encryptedRefreshToken: "revoked-envelope",
                  tokenKeyVersion: "v1",
                  status: "revoked",
                },
              ]),
            })),
          })),
        };
      }
      return {
        from: vi.fn(() => ({
          where: vi.fn(async () => {
            if (selectCount === 2) return [{ id: "root-a" }];
            if (selectCount === 3) return [{ id: "output-root-a" }];
            return [];
          }),
        })),
      };
    }),
    transaction: vi.fn(async (operation: (database: unknown) => Promise<unknown>) =>
      operation(transactionDatabase),
    ),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    })),
  };
  return database as unknown as Database;
}

function testConfig(): ProductionDropboxConfig {
  return {
    appBaseUrl: "https://corpus.example",
    appKey: "app-key",
    appSecret: "app-secret",
    redirectUri: "https://corpus.example/api/dropbox/oauth/callback",
    accessType: "app_folder",
    redisUrl: "redis://localhost:6379",
    keyring: new TokenEncryptionKeyring({
      activeVersion: "v1",
      keys: { v1: new Uint8Array(32).fill(7) },
    }),
  };
}
