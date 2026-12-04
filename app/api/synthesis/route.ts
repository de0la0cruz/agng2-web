import { NextResponse, type NextRequest } from "next/server";
import { Queue } from "bullmq";
import { and, eq, isNull } from "drizzle-orm";
import { synthesisRecipeSchema } from "@agng/shared";
import { z } from "zod";

import {
  artifactKindSchema,
  CORPUS17_READING_PROMPT_VERSION,
  coverageModeSchema,
  SYNTHESIS_PROMPT_VERSION,
} from "@agng/ai";
import { auditEvents, outputRoots, synthesisRuns, synthesisTemplates } from "@agng/db";
import {
  FIELD_MODULATION_OVERLAY_SHA256,
  FIELD_MODULATION_OVERLAY_VERSION,
  ONTOLOGY_DATABASE_SHA256,
} from "@agng/regex-ontology";
import {
  CONTEXTUAL_ANNOTATION_VERSION,
  CORPUS17_QUERY_EXPANSION_PROFILE,
  modalityPolaritySchema,
  sourcePostureSchema,
} from "@agng/retrieval";
import {
  CORPUS_JOB_BACKOFF,
  QUEUE_NAMES,
  parseServerEnv,
  sha256,
  synthesisJobSchema,
  type SynthesisJob,
} from "@agng/shared";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../lib/http";
import { mockStore } from "../../../lib/mock-store";
import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "../../../lib/ontology-runtime";
import {
  createProductionAiAdapter,
  runProductionRetrieval,
} from "../../../lib/production-retrieval";

const inputSchema = z.object({
  recipe: synthesisRecipeSchema,
  artifactKind: artifactKindSchema.optional(),
  title: z.string().trim().max(500).optional(),
  coverageMode: coverageModeSchema.default("focused"),
  goal: z.string().max(8_000),
  outline: z.string().max(8_000),
  regexScope: z.enum([
    "recommended_high_specificity_alternation",
    "curated_architecture_alternation",
    "defined_terms_alternation",
    "comprehensive_named_phrases_alternation",
  ]),
  categories: z.array(z.string().min(1)).max(14),
  sourcePostures: z.array(sourcePostureSchema).max(13).default([]),
  modalityPolarities: z.array(modalityPolaritySchema).max(7).default([]),
  documentIds: z.array(z.string().min(1)).min(1).max(100).optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "synthesis", 10);
    const input = inputSchema.parse(await readJsonBody(request, 65_536));
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockStore.createSynthesis(input), { status: 202 });
    }
    const session = await requireProductionSession(request);
    if (!input.documentIds) throw new Error("Choose exact source documents before synthesis.");
    const isCorpusArtifact =
      input.recipe === "custom_synthesis" && input.artifactKind !== undefined;
    if (input.artifactKind && input.recipe !== "custom_synthesis") {
      throw new Error("Corpus Artifact profiles use the shared custom_synthesis recipe.");
    }
    const env = parseServerEnv(process.env);
    if (!env.REDIS_URL) throw new Error("REDIS_URL is required for durable synthesis jobs.");
    const db = getDatabaseHandle().db;
    const goal =
      input.goal.trim() || `Create a source-grounded ${input.recipe.replaceAll("_", " ")}.`;
    const outline = input.outline
      .split(/\r?\n/gu)
      .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/u, "").trim())
      .filter(Boolean)
      .slice(0, 40);
    const retrieval = await runProductionRetrieval(
      db,
      session,
      {
        query: [goal, ...outline].join("\n").slice(0, 8_000),
        documentIds: input.documentIds,
        regexScope: input.regexScope,
        categories: input.categories,
        sourcePostures: input.sourcePostures,
        modalityPolarities: input.modalityPolarities,
        ...(input.artifactKind ? { artifactKind: input.artifactKind } : {}),
        coverageMode: input.coverageMode,
        signal: request.signal,
      },
      createProductionAiAdapter(),
    );
    if (retrieval.passages.length === 0) {
      throw new Error("The selected evidence is insufficient to create a synthesis draft.");
    }
    if (isCorpusArtifact && !retrieval.phase7) {
      throw new Error(
        "Corpus Artifact requires an enabled protocol and active exact C01-C18 binding.",
      );
    }
    const [output] = await db
      .select({ id: outputRoots.id })
      .from(outputRoots)
      .where(
        and(
          eq(outputRoots.tenantId, session.tenantId),
          eq(outputRoots.isDefault, true),
          eq(outputRoots.status, "active"),
          isNull(outputRoots.deletedAt),
        ),
      )
      .limit(1);
    if (!output) throw new Error("Configure an active Dropbox output folder first.");
    const templateName = isCorpusArtifact ? "Corpus Artifact" : builtInTemplateName(input.recipe);
    const promptVersion = isCorpusArtifact
      ? CORPUS17_READING_PROMPT_VERSION
      : SYNTHESIS_PROMPT_VERSION;
    const [template] = await db
      .insert(synthesisTemplates)
      .values({
        tenantId: session.tenantId,
        recipe: input.recipe,
        name: templateName,
        description: "Built-in source-grounded AG:NG synthesis recipe.",
        promptVersion,
        templateConfiguration: isCorpusArtifact
          ? {
              stableKey: "corpus-artifact-v1",
              artifactKinds: artifactKindSchema.options,
              coverageModes: coverageModeSchema.options,
              citationRequired: true,
              sourceSetFrozen: true,
              readingProtocolId: retrieval.phase7?.protocol.id,
            }
          : { citationRequired: true, sourceSetFrozen: true },
        isBuiltIn: true,
        createdByUserId: session.userId,
      })
      .onConflictDoUpdate({
        target: [synthesisTemplates.tenantId, synthesisTemplates.recipe, synthesisTemplates.name],
        set: {
          promptVersion,
          templateConfiguration: isCorpusArtifact
            ? {
                stableKey: "corpus-artifact-v1",
                artifactKinds: artifactKindSchema.options,
                coverageModes: coverageModeSchema.options,
                citationRequired: true,
                sourceSetFrozen: true,
                readingProtocolId: retrieval.phase7?.protocol.id,
              }
            : { citationRequired: true, sourceSetFrozen: true },
          updatedAt: new Date(),
        },
      })
      .returning({ id: synthesisTemplates.id });
    if (!template) throw new Error("The synthesis template could not be resolved.");
    const requestKey = z
      .string()
      .min(16)
      .max(300)
      .regex(/^[A-Za-z0-9._:-]+$/u)
      .parse(request.headers.get("x-idempotency-key"));
    const idempotencyKey = sha256(
      `${session.tenantId}:${session.userId}:${requestKey}:${retrieval.runId}`,
    );
    const sourceSetHash = sha256(
      JSON.stringify(
        retrieval.sources.map((source) => ({
          documentId: source.documentId,
          revision: source.dropboxRevision,
          checksum: source.sourceChecksum,
        })),
      ),
    );
    const [insertedRun] = await db
      .insert(synthesisRuns)
      .values({
        tenantId: session.tenantId,
        corpusRootId: retrieval.boundary.corpusRootId,
        outputRootId: output.id,
        templateId: template.id,
        requestedByUserId: session.userId,
        retrievalRunId: retrieval.runId,
        status: "queued",
        recipe: input.recipe,
        artifactKind: input.artifactKind ?? null,
        artifactTitle: input.title?.trim() || null,
        coverageMode: input.coverageMode,
        goal,
        requestedOutline: outline,
        sourceSetHash,
        regexDatabaseSha256: ONTOLOGY_DATABASE_SHA256,
        calibrationOverlaySha256: FIELD_MODULATION_OVERLAY_SHA256,
        calibrationOverlayVersion: FIELD_MODULATION_OVERLAY_VERSION,
        ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
        ontologyComponents: [...ONTOLOGY_COMPONENTS],
        ...(retrieval.phase7
          ? {
              readingProtocolId: retrieval.phase7.protocol.id,
              readingProtocolVersion: retrieval.phase7.protocol.version,
              readingProtocolSha256: retrieval.phase7.protocol.sha256,
              corpus17BindingSha256: retrieval.phase7.bindingSha256,
              readingPlanSha256: retrieval.phase7.readingPlanSha256,
              evidencePacketSha256: retrieval.phase7.evidencePacketSha256,
              evidenceContentFingerprint: retrieval.phase7.evidenceContentFingerprint,
            }
          : {}),
        contextAnnotationVersion: CONTEXTUAL_ANNOTATION_VERSION,
        contextAnnotationMethod: "deterministic_rules",
        sourcePostureFilters: input.sourcePostures,
        polarityFilters: input.modalityPolarities,
        queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
        regexScopes: [input.regexScope],
        regexCategories: [...new Set(input.categories)].sort(),
        retrievalConfiguration: {
          retrievalRunId: retrieval.runId,
          ...(retrieval.phase7
            ? {
                phase7: {
                  protocol: retrieval.phase7.protocol,
                  bindingSha256: retrieval.phase7.bindingSha256,
                  readingPlan: retrieval.phase7.readingPlan,
                  readingPlanSha256: retrieval.phase7.readingPlanSha256,
                  evidencePacket: retrieval.phase7.evidencePacket,
                  evidencePacketSha256: retrieval.phase7.evidencePacketSha256,
                  evidenceContentFingerprint: retrieval.phase7.evidenceContentFingerprint,
                },
              }
            : {}),
        },
        model: env.OPENAI_MODEL,
        modelConfiguration: {
          structuredOutputs: true,
          maxOutputTokens: 16_000,
          generationCalls: 1,
          maximumRepairCalls: 1,
        },
        promptVersion,
        applicationVersion: "0.1.0",
        idempotencyKey,
      })
      .onConflictDoNothing({
        target: [synthesisRuns.tenantId, synthesisRuns.idempotencyKey],
      })
      .returning({
        id: synthesisRuns.id,
        status: synthesisRuns.status,
        createdAt: synthesisRuns.createdAt,
      });
    const run =
      insertedRun ??
      (
        await db
          .select({
            id: synthesisRuns.id,
            status: synthesisRuns.status,
            createdAt: synthesisRuns.createdAt,
          })
          .from(synthesisRuns)
          .where(
            and(
              eq(synthesisRuns.tenantId, session.tenantId),
              eq(synthesisRuns.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1)
      )[0];
    if (!run) throw new Error("The idempotent synthesis request could not be resolved.");
    if (!insertedRun) {
      return NextResponse.json(
        {
          id: run.id,
          recipe: input.recipe,
          title: templateName,
          markdown: "This synthesis request is already recorded. Its durable state was reused.",
          sourceIds: retrieval.sources.map((source) => source.documentId),
          citations: [],
          status: run.status,
          createdAt: run.createdAt.toISOString(),
          provenance: {
            retrievalRunId: retrieval.runId,
            sourceSetHash,
            regexDatabaseSha256: ONTOLOGY_DATABASE_SHA256,
            calibrationOverlaySha256: FIELD_MODULATION_OVERLAY_SHA256,
            calibrationOverlayVersion: FIELD_MODULATION_OVERLAY_VERSION,
            ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
            ontologyComponents: ONTOLOGY_COMPONENTS,
            contextualAnnotationVersion: CONTEXTUAL_ANNOTATION_VERSION,
            contextualAnnotationMethods: ["deterministic_rules"],
            selectedSourcePostureFilters: input.sourcePostures,
            selectedModalityFilters: input.modalityPolarities,
            queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
            ...(retrieval.phase7 ?? {}),
          },
        },
        { status: run.status === "completed" ? 200 : 202 },
      );
    }
    const job = synthesisJobSchema.parse({
      kind: "synthesize",
      tenantId: session.tenantId,
      requestedByUserId: session.userId,
      idempotencyKey,
      synthesisRunId: run.id,
      corpusRootId: retrieval.boundary.corpusRootId,
      sourceRevisions: retrieval.sources.map((source) => ({
        documentId: source.documentId,
        dropboxRevision: source.dropboxRevision,
        sourceChecksum: source.sourceChecksum,
      })),
    });
    const queue = new Queue<SynthesisJob>(QUEUE_NAMES.corpus, {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: 1 },
      defaultJobOptions: {
        attempts: 5,
        backoff: CORPUS_JOB_BACKOFF,
        removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5_000 },
        removeOnFail: false,
      },
    });
    try {
      const queued = await queue.add(job.kind, job, { jobId: idempotencyKey });
      if (!queued.id) throw new Error("The synthesis queue returned no job identifier.");
      await db
        .update(synthesisRuns)
        .set({ queueJobId: queued.id })
        .where(and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, run.id)));
    } catch (error) {
      await db
        .update(synthesisRuns)
        .set({
          status: "failed",
          errorCode: "queue_failed",
          errorMessage: "The synthesis job could not be queued.",
          completedAt: new Date(),
        })
        .where(and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, run.id)));
      throw error;
    } finally {
      await queue.close();
    }
    await db.insert(auditEvents).values({
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: "synthesis.queued",
      resourceType: "synthesis_run",
      resourceId: run.id,
      details: {
        recipe: input.recipe,
        artifactKind: input.artifactKind ?? null,
        coverageMode: input.coverageMode,
        sourceCount: retrieval.sources.length,
        protocolSha256: retrieval.phase7?.protocol.sha256 ?? null,
      },
    });
    return NextResponse.json(
      {
        id: run.id,
        recipe: input.recipe,
        title: templateName,
        markdown:
          "Draft generation is queued. This view will update when citation validation completes.",
        sourceIds: retrieval.sources.map((source) => source.documentId),
        citations: [],
        status: "queued",
        createdAt: run.createdAt.toISOString(),
        provenance: {
          retrievalRunId: retrieval.runId,
          sourceSetHash,
          regexDatabaseSha256: ONTOLOGY_DATABASE_SHA256,
          calibrationOverlaySha256: FIELD_MODULATION_OVERLAY_SHA256,
          calibrationOverlayVersion: FIELD_MODULATION_OVERLAY_VERSION,
          contextualAnnotationVersion: CONTEXTUAL_ANNOTATION_VERSION,
          contextualAnnotationMethods: ["deterministic_rules"],
          selectedSourcePostureFilters: input.sourcePostures,
          selectedModalityFilters: input.modalityPolarities,
          queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
          ...(retrieval.phase7 ?? {}),
        },
      },
      { status: 202 },
    );
  } catch (error) {
    return jsonError(error);
  }
}

function builtInTemplateName(recipe: z.infer<typeof synthesisRecipeSchema>): string {
  return recipe
    .split("_")
    .map((word) => word.charAt(0).toLocaleUpperCase("en-US") + word.slice(1))
    .join(" ");
}
