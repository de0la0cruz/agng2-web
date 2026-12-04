import { Queue } from "bullmq";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  auditEvents,
  cleanupRuns,
  corpusRoots,
  dropboxConnections,
  outputRoots,
  retrievalRunSources,
  synthesisRuns,
  synthesisTemplates,
  syncCursors,
  syncRuns,
} from "@agng/db";
import {
  CORPUS_JOB_BACKOFF,
  QUEUE_NAMES,
  cleanupJobSchema,
  parseServerEnv,
  sha256,
  synthesisJobSchema,
  syncJobSchema,
  type CorpusJob,
} from "@agng/shared";

import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import {
  assertMutationRequest,
  enforceRateLimit,
  HttpError,
  isMockMode,
  jsonError,
  requireMockSession,
} from "../../../../../lib/http";
import { loadLiveSnapshot } from "../../../../../lib/live-store";
import { mockStore } from "../../../../../lib/mock-store";
import { isRetryableRun } from "../../../../../lib/run-actions";
import { connectionCleanupIdempotencyKey } from "../../../../../lib/dropbox-service";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "run-retry", 10);
    const { id } = await context.params;
    if (isMockMode()) {
      requireMockSession(request);
      const run = mockStore.snapshot().runs.find((candidate) => candidate.id === id);
      if (!run) throw new HttpError(404, "Run not found in this workspace.");
      if (!isRetryableRun(run)) {
        throw new HttpError(
          409,
          "Only failed or cancelled sync and synthesis runs can be retried.",
        );
      }
      const retried = mockStore.retryRun(id);
      return NextResponse.json(
        { runs: retried.snapshot.runs, retriedRunId: retried.retriedRunId },
        { status: 202 },
      );
    }

    const session = await requireProductionSession(request);
    z.uuid().parse(id);
    const env = parseServerEnv(process.env);
    if (!env.REDIS_URL) throw new Error("REDIS_URL is required for durable job retries.");
    const db = getDatabaseHandle().db;
    const retryKey = sha256(`${session.tenantId}:${id}:manual-retry:v1`);

    const [cleanupRun] = await db
      .select({
        id: cleanupRuns.id,
        connectionId: cleanupRuns.connectionId,
        idempotencyKey: cleanupRuns.idempotencyKey,
      })
      .from(cleanupRuns)
      .where(
        and(
          eq(cleanupRuns.tenantId, session.tenantId),
          eq(cleanupRuns.id, id),
          inArray(cleanupRuns.status, ["failed", "cancelled"]),
        ),
      )
      .limit(1);
    if (cleanupRun) {
      if (
        cleanupRun.idempotencyKey !==
        connectionCleanupIdempotencyKey(session.tenantId, cleanupRun.connectionId)
      ) {
        throw new HttpError(409, "The cleanup run identity failed validation.");
      }
      const [connection] = await db
        .select({ status: dropboxConnections.status })
        .from(dropboxConnections)
        .where(
          and(
            eq(dropboxConnections.tenantId, session.tenantId),
            eq(dropboxConnections.id, cleanupRun.connectionId),
          ),
        )
        .limit(1);
      if (connection && connection.status !== "deleting") {
        throw new HttpError(409, "Only a revoked connection in deletion state can be cleaned up.");
      }
      if (!connection) {
        const [completedDeletion] = await db
          .select({ id: auditEvents.id })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.tenantId, session.tenantId),
              eq(auditEvents.action, "dropbox.connection_data_deleted"),
              eq(auditEvents.resourceType, "dropbox_connection"),
              eq(auditEvents.resourceId, cleanupRun.connectionId),
            ),
          )
          .limit(1);
        if (!completedDeletion) {
          throw new HttpError(409, "The cleanup target is no longer available.");
        }
      }
      const cleanupJob = cleanupJobSchema.parse({
        kind: "cleanup_hosted_data",
        tenantId: session.tenantId,
        requestedByUserId: session.userId,
        idempotencyKey: cleanupRun.idempotencyKey,
        connectionId: cleanupRun.connectionId,
      });
      const queue = new Queue<CorpusJob, unknown, CorpusJob["kind"]>(QUEUE_NAMES.corpus, {
        connection: { url: env.REDIS_URL, maxRetriesPerRequest: 1 },
        defaultJobOptions: {
          attempts: 5,
          backoff: CORPUS_JOB_BACKOFF,
          removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5_000 },
          removeOnFail: false,
        },
      });
      try {
        const existing = await queue.getJob(cleanupRun.idempotencyKey);
        let queueJobId: string | undefined;
        if (existing) {
          const state = await existing.getState();
          if (state === "failed") await existing.retry();
          else if (state === "completed") {
            await existing.remove();
            const queued = await queue.add(cleanupJob.kind, cleanupJob, {
              jobId: cleanupRun.idempotencyKey,
            });
            if (!queued.id) throw new Error("The cleanup retry queue returned no identifier.");
            queueJobId = queued.id;
          }
          queueJobId ??= existing.id ?? cleanupRun.idempotencyKey;
        } else {
          const queued = await queue.add(cleanupJob.kind, cleanupJob, {
            jobId: cleanupRun.idempotencyKey,
          });
          if (!queued.id) throw new Error("The cleanup retry queue returned no identifier.");
          queueJobId = queued.id;
        }
        if (!queueJobId) throw new Error("The cleanup retry queue returned no identifier.");
        await db.transaction(async (transaction) => {
          await transaction
            .update(cleanupRuns)
            .set({
              status: "queued",
              queueJobId,
              retryCount: sql`${cleanupRuns.retryCount} + 1`,
              errorCode: null,
              errorMessage: null,
              startedAt: null,
              finishedAt: null,
            })
            .where(
              and(eq(cleanupRuns.tenantId, session.tenantId), eq(cleanupRuns.id, cleanupRun.id)),
            );
          await transaction.insert(auditEvents).values({
            tenantId: session.tenantId,
            actorUserId: session.userId,
            action: "run.retry_requested",
            resourceType: "run",
            resourceId: cleanupRun.id,
            details: { previousRunId: cleanupRun.id, kind: "cleanup_hosted_data" },
          });
        });
      } finally {
        await queue.close();
      }
      const snapshot = await loadLiveSnapshot(db, session);
      return NextResponse.json(
        { runs: snapshot.runs, retriedRunId: cleanupRun.id },
        { status: 202 },
      );
    }

    let retriedRunId: string;
    let job: CorpusJob;

    const [syncRun] = await db
      .select({
        id: syncRuns.id,
        status: syncRuns.status,
        corpusRootId: syncRuns.corpusRootId,
        connectionId: corpusRoots.connectionId,
        rootStatus: corpusRoots.status,
        connectionStatus: dropboxConnections.status,
        cursorId: syncCursors.id,
      })
      .from(syncRuns)
      .innerJoin(
        corpusRoots,
        and(
          eq(corpusRoots.tenantId, syncRuns.tenantId),
          eq(corpusRoots.id, syncRuns.corpusRootId),
          isNull(corpusRoots.deletedAt),
        ),
      )
      .innerJoin(
        dropboxConnections,
        and(
          eq(dropboxConnections.tenantId, syncRuns.tenantId),
          eq(dropboxConnections.id, corpusRoots.connectionId),
        ),
      )
      .leftJoin(
        syncCursors,
        and(
          eq(syncCursors.tenantId, syncRuns.tenantId),
          eq(syncCursors.corpusRootId, syncRuns.corpusRootId),
        ),
      )
      .where(
        and(
          eq(syncRuns.tenantId, session.tenantId),
          eq(syncRuns.id, id),
          inArray(syncRuns.status, ["failed", "cancelled"]),
        ),
      )
      .limit(1);

    if (syncRun) {
      if (syncRun.rootStatus !== "active" || syncRun.connectionStatus !== "active") {
        throw new HttpError(
          409,
          "Reactivate the Dropbox connection and corpus root before retrying synchronization.",
        );
      }
      const created = await db.transaction(async (transaction) => {
        const [inserted] = await transaction
          .insert(syncRuns)
          .values({
            tenantId: session.tenantId,
            corpusRootId: syncRun.corpusRootId,
            requestedByUserId: session.userId,
            trigger: "manual",
            status: "queued",
            idempotencyKey: retryKey,
          })
          .onConflictDoNothing({ target: [syncRuns.tenantId, syncRuns.idempotencyKey] })
          .returning({ id: syncRuns.id });
        if (inserted) {
          await transaction.insert(auditEvents).values({
            tenantId: session.tenantId,
            actorUserId: session.userId,
            action: "run.retry_requested",
            resourceType: "run",
            resourceId: inserted.id,
            details: { previousRunId: id, kind: "sync_corpus" },
          });
        }
        return inserted;
      });
      if (!created) {
        const [existing] = await db
          .select({ id: syncRuns.id })
          .from(syncRuns)
          .where(
            and(eq(syncRuns.tenantId, session.tenantId), eq(syncRuns.idempotencyKey, retryKey)),
          )
          .limit(1);
        if (!existing) throw new Error("The idempotent synchronization retry was not found.");
        const snapshot = await loadLiveSnapshot(db, session);
        return NextResponse.json(
          { runs: snapshot.runs, retriedRunId: existing.id },
          { status: 202 },
        );
      }
      retriedRunId = created.id;
      job = syncJobSchema.parse({
        kind: "sync_corpus",
        tenantId: session.tenantId,
        requestedByUserId: session.userId,
        idempotencyKey: retryKey,
        corpusRootId: syncRun.corpusRootId,
        dropboxConnectionId: syncRun.connectionId,
        mode: syncRun.cursorId ? "incremental" : "initial",
      });
    } else {
      const [synthesisRun] = await db
        .select({
          id: synthesisRuns.id,
          corpusRootId: synthesisRuns.corpusRootId,
          outputRootId: synthesisRuns.outputRootId,
          templateId: synthesisRuns.templateId,
          retrievalRunId: synthesisRuns.retrievalRunId,
          recipe: synthesisRuns.recipe,
          goal: synthesisRuns.goal,
          requestedOutline: synthesisRuns.requestedOutline,
          sourceSetHash: synthesisRuns.sourceSetHash,
          regexDatabaseSha256: synthesisRuns.regexDatabaseSha256,
          calibrationOverlaySha256: synthesisRuns.calibrationOverlaySha256,
          calibrationOverlayVersion: synthesisRuns.calibrationOverlayVersion,
          contextAnnotationVersion: synthesisRuns.contextAnnotationVersion,
          contextAnnotationMethod: synthesisRuns.contextAnnotationMethod,
          sourcePostureFilters: synthesisRuns.sourcePostureFilters,
          polarityFilters: synthesisRuns.polarityFilters,
          queryExpansionProfile: synthesisRuns.queryExpansionProfile,
          regexScopes: synthesisRuns.regexScopes,
          regexCategories: synthesisRuns.regexCategories,
          retrievalConfiguration: synthesisRuns.retrievalConfiguration,
          model: synthesisRuns.model,
          modelConfiguration: synthesisRuns.modelConfiguration,
          promptVersion: synthesisRuns.promptVersion,
          applicationVersion: synthesisRuns.applicationVersion,
          retryCount: synthesisRuns.retryCount,
          corpusRootStatus: corpusRoots.status,
          corpusRootDeletedAt: corpusRoots.deletedAt,
          corpusConnectionId: corpusRoots.connectionId,
          outputRootStatus: outputRoots.status,
          outputRootDeletedAt: outputRoots.deletedAt,
          outputConnectionId: outputRoots.connectionId,
          templateDeletedAt: synthesisTemplates.deletedAt,
        })
        .from(synthesisRuns)
        .innerJoin(
          corpusRoots,
          and(
            eq(corpusRoots.tenantId, synthesisRuns.tenantId),
            eq(corpusRoots.id, synthesisRuns.corpusRootId),
          ),
        )
        .innerJoin(
          outputRoots,
          and(
            eq(outputRoots.tenantId, synthesisRuns.tenantId),
            eq(outputRoots.id, synthesisRuns.outputRootId),
          ),
        )
        .innerJoin(
          synthesisTemplates,
          and(
            eq(synthesisTemplates.tenantId, synthesisRuns.tenantId),
            eq(synthesisTemplates.id, synthesisRuns.templateId),
          ),
        )
        .where(
          and(
            eq(synthesisRuns.tenantId, session.tenantId),
            eq(synthesisRuns.id, id),
            inArray(synthesisRuns.status, ["failed", "cancelled"]),
          ),
        )
        .limit(1);
      if (!synthesisRun?.retrievalRunId) {
        throw new HttpError(
          404,
          "The run is not a retryable synchronization or synthesis attempt in this workspace.",
        );
      }
      if (
        synthesisRun.corpusRootStatus !== "active" ||
        synthesisRun.corpusRootDeletedAt !== null ||
        synthesisRun.outputRootStatus !== "active" ||
        synthesisRun.outputRootDeletedAt !== null ||
        synthesisRun.templateDeletedAt !== null
      ) {
        throw new HttpError(
          409,
          "Reactivate the synthesis corpus, output folder, and template before retrying.",
        );
      }
      const connectionIds = [
        ...new Set([synthesisRun.corpusConnectionId, synthesisRun.outputConnectionId]),
      ];
      const activeConnections = await db
        .select({ id: dropboxConnections.id })
        .from(dropboxConnections)
        .where(
          and(
            eq(dropboxConnections.tenantId, session.tenantId),
            inArray(dropboxConnections.id, connectionIds),
            eq(dropboxConnections.status, "active"),
          ),
        );
      if (activeConnections.length !== connectionIds.length) {
        throw new HttpError(409, "Reconnect Dropbox before retrying this synthesis.");
      }
      const sources = await db
        .select({
          documentId: retrievalRunSources.documentId,
          corpusRootId: retrievalRunSources.corpusRootId,
          dropboxRevision: retrievalRunSources.dropboxRevision,
          sourceChecksum: retrievalRunSources.sourceSha256,
        })
        .from(retrievalRunSources)
        .where(
          and(
            eq(retrievalRunSources.tenantId, session.tenantId),
            eq(retrievalRunSources.retrievalRunId, synthesisRun.retrievalRunId),
          ),
        )
        .orderBy(retrievalRunSources.ordinal);
      if (sources.length === 0) {
        throw new HttpError(
          409,
          "The frozen synthesis source revisions are unavailable for retry.",
        );
      }
      const sourceRootIds = [...new Set(sources.map((source) => source.corpusRootId))];
      const activeSourceRoots = await db
        .select({ id: corpusRoots.id })
        .from(corpusRoots)
        .innerJoin(
          dropboxConnections,
          and(
            eq(dropboxConnections.tenantId, corpusRoots.tenantId),
            eq(dropboxConnections.id, corpusRoots.connectionId),
            eq(dropboxConnections.status, "active"),
          ),
        )
        .where(
          and(
            eq(corpusRoots.tenantId, session.tenantId),
            inArray(corpusRoots.id, sourceRootIds),
            eq(corpusRoots.status, "active"),
            isNull(corpusRoots.deletedAt),
          ),
        );
      if (activeSourceRoots.length !== sourceRootIds.length) {
        throw new HttpError(
          409,
          "Reconnect and reactivate every frozen source root before retrying this synthesis.",
        );
      }
      const frozenSourceSetHash = sha256(
        JSON.stringify(
          sources.map((source) => ({
            documentId: source.documentId,
            revision: source.dropboxRevision,
            checksum: source.sourceChecksum,
          })),
        ),
      );
      if (frozenSourceSetHash !== synthesisRun.sourceSetHash) {
        throw new HttpError(
          409,
          "The frozen synthesis source manifest no longer matches the original run.",
        );
      }
      const created = await db.transaction(async (transaction) => {
        const [inserted] = await transaction
          .insert(synthesisRuns)
          .values({
            tenantId: session.tenantId,
            corpusRootId: synthesisRun.corpusRootId,
            outputRootId: synthesisRun.outputRootId,
            templateId: synthesisRun.templateId,
            requestedByUserId: session.userId,
            retrievalRunId: synthesisRun.retrievalRunId,
            status: "queued",
            recipe: synthesisRun.recipe,
            goal: synthesisRun.goal,
            requestedOutline: synthesisRun.requestedOutline,
            sourceSetHash: synthesisRun.sourceSetHash,
            regexDatabaseSha256: synthesisRun.regexDatabaseSha256,
            calibrationOverlaySha256: synthesisRun.calibrationOverlaySha256,
            calibrationOverlayVersion: synthesisRun.calibrationOverlayVersion,
            contextAnnotationVersion: synthesisRun.contextAnnotationVersion,
            contextAnnotationMethod: synthesisRun.contextAnnotationMethod,
            sourcePostureFilters: synthesisRun.sourcePostureFilters,
            polarityFilters: synthesisRun.polarityFilters,
            queryExpansionProfile: synthesisRun.queryExpansionProfile,
            regexScopes: synthesisRun.regexScopes,
            regexCategories: synthesisRun.regexCategories,
            retrievalConfiguration: synthesisRun.retrievalConfiguration,
            model: synthesisRun.model,
            modelConfiguration: synthesisRun.modelConfiguration,
            promptVersion: synthesisRun.promptVersion,
            applicationVersion: synthesisRun.applicationVersion,
            retryCount: synthesisRun.retryCount + 1,
            idempotencyKey: retryKey,
          })
          .onConflictDoNothing({
            target: [synthesisRuns.tenantId, synthesisRuns.idempotencyKey],
          })
          .returning({ id: synthesisRuns.id });
        if (inserted) {
          await transaction.insert(auditEvents).values({
            tenantId: session.tenantId,
            actorUserId: session.userId,
            action: "run.retry_requested",
            resourceType: "run",
            resourceId: inserted.id,
            details: { previousRunId: id, kind: "synthesize" },
          });
        }
        return inserted;
      });
      if (!created) {
        const [existing] = await db
          .select({ id: synthesisRuns.id })
          .from(synthesisRuns)
          .where(
            and(
              eq(synthesisRuns.tenantId, session.tenantId),
              eq(synthesisRuns.idempotencyKey, retryKey),
            ),
          )
          .limit(1);
        if (!existing) throw new Error("The idempotent synthesis retry was not found.");
        const snapshot = await loadLiveSnapshot(db, session);
        return NextResponse.json(
          { runs: snapshot.runs, retriedRunId: existing.id },
          { status: 202 },
        );
      }
      retriedRunId = created.id;
      job = synthesisJobSchema.parse({
        kind: "synthesize",
        tenantId: session.tenantId,
        requestedByUserId: session.userId,
        idempotencyKey: retryKey,
        synthesisRunId: created.id,
        corpusRootId: synthesisRun.corpusRootId,
        sourceRevisions: sources.map(({ documentId, dropboxRevision, sourceChecksum }) => ({
          documentId,
          dropboxRevision,
          sourceChecksum,
        })),
      });
    }

    const queue = new Queue<CorpusJob, unknown, CorpusJob["kind"]>(QUEUE_NAMES.corpus, {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: 1 },
      defaultJobOptions: {
        attempts: 5,
        backoff: CORPUS_JOB_BACKOFF,
        removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5_000 },
        removeOnFail: false,
      },
    });
    try {
      const queued = await queue.add(job.kind, job, { jobId: retryKey });
      if (!queued.id) throw new Error("The retry queue returned no job identifier.");
      if (job.kind === "sync_corpus") {
        await db
          .update(syncRuns)
          .set({ queueJobId: queued.id })
          .where(and(eq(syncRuns.tenantId, session.tenantId), eq(syncRuns.id, retriedRunId)));
      } else {
        await db
          .update(synthesisRuns)
          .set({ queueJobId: queued.id })
          .where(
            and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, retriedRunId)),
          );
      }
    } catch (error) {
      const failure = {
        status: "failed" as const,
        errorCode: "queue_failed",
        errorMessage: "The durable retry could not be queued.",
      };
      if (job.kind === "sync_corpus") {
        await db
          .update(syncRuns)
          .set({ ...failure, finishedAt: new Date() })
          .where(and(eq(syncRuns.tenantId, session.tenantId), eq(syncRuns.id, retriedRunId)));
      } else {
        await db
          .update(synthesisRuns)
          .set({ ...failure, completedAt: new Date() })
          .where(
            and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, retriedRunId)),
          );
      }
      throw error;
    } finally {
      await queue.close();
    }

    const snapshot = await loadLiveSnapshot(db, session);
    return NextResponse.json({ runs: snapshot.runs, retriedRunId }, { status: 202 });
  } catch (error) {
    return jsonError(error);
  }
}
