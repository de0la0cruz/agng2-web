import { Queue } from "bullmq";
import { NextResponse, type NextRequest } from "next/server";
import { resolve } from "node:path";

import { loadCorpus17ReadingProtocol } from "@agng/ai";
import {
  EXPECTED_MIGRATION_COUNT,
  EXPECTED_MIGRATION_TAG,
  isMigrationLedgerCurrent,
} from "@agng/db";
import {
  AGNG_APPLICATION_BUILD_ID,
  CORPUS_WORKER_HEARTBEAT_KEY,
  QUEUE_NAMES,
  corpusWorkerIdentity,
  parseServerEnv,
  sha256,
} from "@agng/shared";

import { getDatabaseHandle } from "../../../lib/auth";
import { getProductionDropboxConfig } from "../../../lib/dropbox-service";
import { enforceRateLimit } from "../../../lib/http";
import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "../../../lib/ontology-runtime";

export async function GET(request: NextRequest): Promise<NextResponse> {
  enforceRateLimit(request, "health", 120);
  const env = parseServerEnv(process.env);
  const readingProtocol = loadCorpus17ReadingProtocol();
  const normalizedStoragePathSha256 = sha256(
    resolve(env.NORMALIZED_STORAGE_DIR ?? resolve("data", "normalized")),
  );
  const expectedWorkerIdentity = corpusWorkerIdentity({
    readingProtocolSha256: readingProtocol.checksum,
    normalizedStoragePathSha256,
  });
  if (env.MOCK_EXTERNAL_SERVICES) {
    return NextResponse.json({
      status: "ok",
      version: "0.1.0",
      mode: "mock",
      checks: {
        web: "ok",
        worker: "mock",
        postgres: "mock",
        migrations: "mock",
        redis: "mock",
        dropbox: "mock",
        openai: "mock",
      },
      details: {
        runtime: {
          applicationBuildId: AGNG_APPLICATION_BUILD_ID,
          readingProtocolSha256: readingProtocol.checksum,
          normalizedStoragePathSha256,
          expectedWorkerIdentity,
        },
        ontology: {
          runtimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
          components: ONTOLOGY_COMPONENTS,
        },
        queueWorkers: 1,
        migrations: {
          expectedCount: EXPECTED_MIGRATION_COUNT,
          expectedTag: EXPECTED_MIGRATION_TAG,
          status: "mock",
        },
      },
    });
  }

  const checks = {
    web: "ok",
    worker: "unavailable",
    postgres: "unavailable",
    migrations: "unavailable",
    redis: "unavailable",
    dropbox: "unavailable",
    openai: env.OPENAI_API_KEY ? "configured" : "unavailable",
  };
  const details = {
    runtime: {
      applicationBuildId: AGNG_APPLICATION_BUILD_ID,
      readingProtocolSha256: readingProtocol.checksum,
      normalizedStoragePathSha256,
      expectedWorkerIdentity,
      workerIdentity: null as string | null,
      workerHeartbeatAt: null as string | null,
    },
    ontology: {
      runtimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
      components: ONTOLOGY_COMPONENTS,
    },
    queueWorkers: 0,
    migrations: {
      expectedCount: EXPECTED_MIGRATION_COUNT,
      expectedTag: EXPECTED_MIGRATION_TAG,
      appliedCount: 0,
      latestTimestamp: 0,
    },
  };
  let handle: ReturnType<typeof getDatabaseHandle> | undefined;
  try {
    handle = getDatabaseHandle();
    await handle.client`select 1 as healthy`;
    checks.postgres = "ok";
  } catch {
    checks.postgres = "unavailable";
  }
  if (checks.postgres === "ok" && handle) {
    try {
      const migrationRows = await handle.client`
        select hash, created_at::text as created_at
        from drizzle.__drizzle_migrations
        order by created_at, id
      `;
      const appliedLedger = migrationRows.map((row) => ({
        hash: String(row.hash ?? ""),
        createdAt: Number(row.created_at ?? 0),
      }));
      const appliedCount = appliedLedger.length;
      const latestTimestamp = appliedLedger.at(-1)?.createdAt ?? 0;
      details.migrations.appliedCount = appliedCount;
      details.migrations.latestTimestamp = latestTimestamp;
      checks.migrations = isMigrationLedgerCurrent(appliedLedger) ? "ok" : "stale";
    } catch {
      checks.migrations = "unavailable";
    }
  }
  if (env.REDIS_URL) {
    const queue = new Queue(QUEUE_NAMES.corpus, {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: 1 },
    });
    try {
      await queue.waitUntilReady();
      const client = await queue.client;
      const [, workers, heartbeatJson] = await Promise.all([
        queue.getJobCounts("waiting", "active", "failed"),
        queue.getWorkers(),
        client.get(CORPUS_WORKER_HEARTBEAT_KEY),
      ]);
      const heartbeat = parseWorkerHeartbeat(heartbeatJson);
      details.queueWorkers = workers.length;
      details.runtime.workerIdentity = heartbeat?.workerIdentity ?? null;
      details.runtime.workerHeartbeatAt = heartbeat?.heartbeatAt ?? null;
      checks.redis = "ok";
      checks.worker =
        workers.length === 1 &&
        heartbeat?.applicationBuildId === AGNG_APPLICATION_BUILD_ID &&
        heartbeat.readingProtocolSha256 === readingProtocol.checksum &&
        heartbeat.normalizedStoragePathSha256 === normalizedStoragePathSha256 &&
        heartbeat.workerIdentity === expectedWorkerIdentity &&
        Date.now() - Date.parse(heartbeat.heartbeatAt) < 15_000
          ? "ok"
          : "identity_mismatch";
    } catch {
      checks.redis = "unavailable";
      checks.worker = "unavailable";
    } finally {
      await queue.close().catch(() => undefined);
    }
  }
  try {
    getProductionDropboxConfig();
    checks.dropbox = "configured";
  } catch {
    checks.dropbox = "unavailable";
  }
  const healthy =
    checks.worker === "ok" &&
    checks.postgres === "ok" &&
    checks.migrations === "ok" &&
    checks.redis === "ok" &&
    checks.dropbox === "configured" &&
    checks.openai === "configured";
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      version: "0.1.0",
      mode: "live",
      checks,
      details,
    },
    { status: healthy ? 200 : 503 },
  );
}

function parseWorkerHeartbeat(value: string | null): {
  applicationBuildId: string;
  readingProtocolSha256: string;
  normalizedStoragePathSha256: string;
  workerIdentity: string;
  heartbeatAt: string;
} | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const fields = [
      "applicationBuildId",
      "readingProtocolSha256",
      "normalizedStoragePathSha256",
      "workerIdentity",
      "heartbeatAt",
    ] as const;
    if (fields.some((field) => typeof parsed[field] !== "string")) return null;
    if (!Number.isFinite(Date.parse(parsed.heartbeatAt as string))) return null;
    return {
      applicationBuildId: parsed.applicationBuildId as string,
      readingProtocolSha256: parsed.readingProtocolSha256 as string,
      normalizedStoragePathSha256: parsed.normalizedStoragePathSha256 as string,
      workerIdentity: parsed.workerIdentity as string,
      heartbeatAt: parsed.heartbeatAt as string,
    };
  } catch {
    return null;
  }
}
