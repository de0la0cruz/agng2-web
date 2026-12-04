import { NextResponse, type NextRequest } from "next/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import {
  createArtifactFilename,
  createProvenanceManifest,
  artifactKindSchema,
  coverageModeSchema,
  modalityFilterSchema,
  provenanceOntologyComponentSchema,
  provenancePathForArtifact,
  serializeProvenanceManifest,
  sourcePostureFilterSchema,
  synthesisPlanSchema,
  validationIssueCodeSchema,
} from "@agng/ai";
import {
  auditEvents,
  corpusRoots,
  createTenantRepository,
  documents,
  openaiFileMappings,
  openaiVectorStores,
  outputArtifacts,
  outputRoots,
  retrievalRuns,
  retrievedPassages,
  synthesisRuns,
  synthesisSources,
} from "@agng/db";
import {
  DropboxAdapterError,
  joinDropboxPath,
  type DropboxAdapter,
  type DropboxFileEntry,
  type DropboxUploadInput,
} from "@agng/dropbox";
import { sha256 } from "@agng/shared";

import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import {
  getProductionDropboxConfig,
  getTenantDropboxAdapter,
} from "../../../../../lib/dropbox-service";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  requireMockSession,
} from "../../../../../lib/http";
import { mockStore } from "../../../../../lib/mock-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return handleSynthesisApprovalAction(
    request,
    context,
    request.nextUrl.pathname.endsWith("/save") ? "save" : "approve",
  );
}

async function handleSynthesisApprovalAction(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
  action: "approve" | "save",
): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, `synthesis-${action}`, 10);
    const { id } = await context.params;
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(
        action === "approve" ? mockStore.approveSynthesis(id) : mockStore.saveApprovedSynthesis(id),
      );
    }
    z.uuid().parse(id);
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    const [run] = await db
      .select({
        id: synthesisRuns.id,
        status: synthesisRuns.status,
        corpusRootId: synthesisRuns.corpusRootId,
        outputRootId: synthesisRuns.outputRootId,
        retrievalRunId: synthesisRuns.retrievalRunId,
        recipe: synthesisRuns.recipe,
        finalMarkdown: synthesisRuns.finalMarkdown,
        synthesisPlan: synthesisRuns.synthesisPlan,
        citationValidation: synthesisRuns.citationValidation,
        artifactKind: synthesisRuns.artifactKind,
        artifactTitle: synthesisRuns.artifactTitle,
        coverageMode: synthesisRuns.coverageMode,
        readingProtocolId: synthesisRuns.readingProtocolId,
        readingProtocolVersion: synthesisRuns.readingProtocolVersion,
        readingProtocolSha256: synthesisRuns.readingProtocolSha256,
        corpus17BindingSha256: synthesisRuns.corpus17BindingSha256,
        readingPlanSha256: synthesisRuns.readingPlanSha256,
        evidencePacketSha256: synthesisRuns.evidencePacketSha256,
        evidenceContentFingerprint: synthesisRuns.evidenceContentFingerprint,
        methodTrace: synthesisRuns.methodTrace,
        validationIssueCodes: synthesisRuns.validationIssueCodes,
        regexDatabaseSha256: synthesisRuns.regexDatabaseSha256,
        calibrationOverlaySha256: synthesisRuns.calibrationOverlaySha256,
        calibrationOverlayVersion: synthesisRuns.calibrationOverlayVersion,
        ontologyRuntimeSha256: synthesisRuns.ontologyRuntimeSha256,
        ontologyComponents: synthesisRuns.ontologyComponents,
        contextAnnotationVersion: synthesisRuns.contextAnnotationVersion,
        contextAnnotationMethod: synthesisRuns.contextAnnotationMethod,
        sourcePostureFilters: synthesisRuns.sourcePostureFilters,
        polarityFilters: synthesisRuns.polarityFilters,
        queryExpansionProfile: synthesisRuns.queryExpansionProfile,
        regexScopes: synthesisRuns.regexScopes,
        regexCategories: synthesisRuns.regexCategories,
        retrievalConfiguration: retrievalRuns.retrievalConfig,
        model: synthesisRuns.model,
        modelConfiguration: synthesisRuns.modelConfiguration,
        promptVersion: synthesisRuns.promptVersion,
        applicationVersion: synthesisRuns.applicationVersion,
        openaiRequestId: synthesisRuns.openaiRequestId,
        usage: synthesisRuns.usage,
        createdAt: synthesisRuns.createdAt,
        approvedAt: synthesisRuns.approvedAt,
        approvedByUserId: synthesisRuns.approvedByUserId,
        outputPath: outputRoots.displayPath,
        outputConnectionId: outputRoots.connectionId,
      })
      .from(synthesisRuns)
      .innerJoin(
        retrievalRuns,
        and(
          eq(retrievalRuns.tenantId, synthesisRuns.tenantId),
          eq(retrievalRuns.id, synthesisRuns.retrievalRunId),
        ),
      )
      .innerJoin(
        outputRoots,
        and(
          eq(outputRoots.tenantId, synthesisRuns.tenantId),
          eq(outputRoots.id, synthesisRuns.outputRootId),
          eq(outputRoots.status, "active"),
          isNull(outputRoots.deletedAt),
        ),
      )
      .where(and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, id)))
      .limit(1);
    if (!run) throw new Error("The synthesis run or output root is unavailable.");

    const [existingArtifact] = await db
      .select()
      .from(outputArtifacts)
      .where(
        and(
          eq(outputArtifacts.tenantId, session.tenantId),
          eq(outputArtifacts.synthesisRunId, run.id),
          isNull(outputArtifacts.deletedAt),
        ),
      )
      .limit(1);
    if (run.status === "completed" && existingArtifact?.status === "written") {
      return NextResponse.json({
        id: run.id,
        recipe: run.recipe,
        title: titleFromPlan(run.synthesisPlan, run.recipe),
        markdown: run.finalMarkdown ?? "",
        sourceIds: [],
        citations: [],
        status: "completed",
        createdAt: run.createdAt.toISOString(),
        artifactPath: existingArtifact.outputPath,
        manifestPath: existingArtifact.manifestPath,
        artifactRevision: existingArtifact.outputDropboxRevision,
        provenance: { durableRecord: true, outputArtifactId: existingArtifact.id },
      });
    }
    if (run.status !== "awaiting_approval" && run.status !== "approved") {
      throw new Error("Only a citation-validated preview can be approved.");
    }
    if (!run.finalMarkdown || !run.synthesisPlan || !run.retrievalRunId) {
      throw new Error("The frozen draft or retrieval manifest is incomplete.");
    }
    if (!run.citationValidation?.valid || run.validationIssueCodes.length > 0) {
      throw new Error("The frozen draft has not passed citation and method validation.");
    }
    const repository = createTenantRepository(db, session.tenantId);
    if (action === "approve") {
      let approvedAt = run.approvedAt;
      if (run.status === "awaiting_approval") {
        const approved = await repository.approveSynthesis(run.id, session.userId);
        if (!approved) throw new Error("The synthesis approval state changed. Refresh and retry.");
        approvedAt = new Date();
        await db.insert(auditEvents).values({
          tenantId: session.tenantId,
          actorUserId: session.userId,
          action: "synthesis.approved",
          resourceType: "synthesis_run",
          resourceId: run.id,
          details: {
            transition: "awaiting_approval_to_approved",
            citationValidation: "passed",
            validationIssueCodes: [],
          },
        });
      }
      return NextResponse.json({
        id: run.id,
        recipe: run.recipe,
        title: titleFromPlan(run.synthesisPlan, run.recipe),
        markdown: run.finalMarkdown,
        sourceIds: [],
        citations: [],
        status: "approved",
        createdAt: run.createdAt.toISOString(),
        provenance: {
          durableRecord: true,
          approval: {
            approvedAt: approvedAt?.toISOString(),
            approvedByUserId: run.approvedByUserId ?? session.userId,
            runId: run.id,
          },
          phase7: phase7Provenance(run),
        },
      });
    }
    if (run.status !== "approved") {
      throw new Error("Approve the frozen draft before saving it to Dropbox.");
    }
    let approvedAt = run.approvedAt;
    if (!approvedAt) {
      const [approvedState] = await db
        .select({ approvedAt: synthesisRuns.approvedAt })
        .from(synthesisRuns)
        .where(and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, run.id)))
        .limit(1);
      approvedAt = approvedState?.approvedAt ?? null;
    }
    if (!approvedAt) throw new Error("The synthesis approval timestamp is unavailable.");
    const plan = synthesisPlanSchema.parse(run.synthesisPlan);
    const sources = await db
      .select({
        tenantId: synthesisSources.tenantId,
        corpusRootId: synthesisSources.corpusRootId,
        documentId: synthesisSources.documentId,
        documentVersionId: synthesisSources.documentVersionId,
        dropboxFileId: synthesisSources.dropboxFileId,
        dropboxRevision: synthesisSources.dropboxRevision,
        displayPath: synthesisSources.displayPath,
        sourceChecksum: synthesisSources.sourceSha256,
        normalizedChecksum: synthesisSources.normalizedSha256,
        extension: documents.extension,
      })
      .from(synthesisSources)
      .innerJoin(
        documents,
        and(
          eq(documents.tenantId, synthesisSources.tenantId),
          eq(documents.id, synthesisSources.documentId),
        ),
      )
      .where(
        and(
          eq(synthesisSources.tenantId, session.tenantId),
          eq(synthesisSources.synthesisRunId, run.id),
        ),
      )
      .orderBy(asc(synthesisSources.ordinal));
    if (sources.length === 0) throw new Error("The synthesis source revisions are unavailable.");
    const sourceHashCounts = new Map<string, number>();
    for (const source of sources) {
      sourceHashCounts.set(
        source.sourceChecksum,
        (sourceHashCounts.get(source.sourceChecksum) ?? 0) + 1,
      );
    }
    const passages = await db
      .select()
      .from(retrievedPassages)
      .where(
        and(
          eq(retrievedPassages.tenantId, session.tenantId),
          eq(retrievedPassages.retrievalRunId, run.retrievalRunId),
        ),
      )
      .orderBy(asc(retrievedPassages.fusedRank));
    const hostedStoreRows = await db
      .select({ id: openaiVectorStores.openaiVectorStoreId })
      .from(openaiFileMappings)
      .innerJoin(
        openaiVectorStores,
        and(
          eq(openaiVectorStores.tenantId, openaiFileMappings.tenantId),
          eq(openaiVectorStores.id, openaiFileMappings.vectorStoreId),
        ),
      )
      .where(
        and(
          eq(openaiFileMappings.tenantId, session.tenantId),
          inArray(
            openaiFileMappings.documentVersionId,
            sources.map((source) => source.documentVersionId),
          ),
          eq(openaiFileMappings.status, "ready"),
          isNull(openaiFileMappings.retiredAt),
          isNull(openaiFileMappings.deletedAt),
          eq(openaiVectorStores.status, "ready"),
          isNull(openaiVectorStores.deletedAt),
        ),
      );
    const vectorStoreIds = [...new Set(hostedStoreRows.map((row) => row.id))].sort();
    const vectorStoreId = vectorStoreIds[0];
    if (!vectorStoreId) throw new Error("The synthesis vector store is unavailable.");
    if (!run.calibrationOverlaySha256 || !run.calibrationOverlayVersion) {
      throw new Error(
        "This draft predates the active calibration metadata. Regenerate it before approval.",
      );
    }
    if (!run.ontologyRuntimeSha256 || run.ontologyComponents.length === 0) {
      throw new Error(
        "This draft predates composite ontology provenance. Regenerate it before approval.",
      );
    }
    const finalMarkdown = run.finalMarkdown;
    const calibrationOverlaySha256 = run.calibrationOverlaySha256;
    const calibrationOverlayVersion = run.calibrationOverlayVersion;
    const ontologyRuntimeSha256 = run.ontologyRuntimeSha256;
    const ontologyComponents = provenanceOntologyComponentSchema
      .array()
      .parse(run.ontologyComponents);
    const selectedSourcePostureFilters = sourcePostureFilterSchema
      .array()
      .parse(run.sourcePostureFilters.map(normalizeHistoricalSourcePostureFilter));
    const selectedModalityFilters = modalityFilterSchema
      .array()
      .parse(run.polarityFilters.map(normalizeHistoricalModalityFilter));
    const sourceRoots = await db
      .select({ path: corpusRoots.displayPath })
      .from(corpusRoots)
      .where(
        and(
          eq(corpusRoots.tenantId, session.tenantId),
          eq(corpusRoots.connectionId, run.outputConnectionId),
          isNull(corpusRoots.deletedAt),
        ),
      );
    const title = titleFromPlan(run.synthesisPlan, run.recipe);
    const filename = createArtifactFilename({
      title,
      runId: run.id,
      generatedAt: run.createdAt,
    });
    const artifactPath = existingArtifact?.outputPath ?? joinDropboxPath(run.outputPath, filename);
    const manifestPath = existingArtifact?.manifestPath ?? provenancePathForArtifact(artifactPath);
    let artifactRevision = existingArtifact?.outputDropboxRevision ?? undefined;
    let artifactDropboxFileId = existingArtifact?.outputDropboxFileId ?? undefined;
    // Approval is the immutable write authorization event. Reusing its persisted timestamp keeps
    // provenance bytes stable if Dropbox accepted a write but the HTTP/DB response was lost.
    const writtenAt = approvedAt;
    const buildManifest = (outputDropboxRevision: string) =>
      createProvenanceManifest({
        runId: run.id,
        tenantRef: session.tenantId,
        workspaceRef: session.tenantId,
        corpusRootRef: run.corpusRootId,
        outputPath: artifactPath,
        outputDropboxRevision,
        artifactMarkdown: finalMarkdown,
        model: run.model,
        ...(run.openaiRequestId ? { requestId: run.openaiRequestId } : {}),
        usage: run.usage ?? {},
        vectorStoreId,
        vectorStoreIds,
        retrievalConfiguration: run.retrievalConfiguration,
        passages: passages.map((passage) => ({
          citationId: `citation_${passage.id}`,
          passageId: passage.id,
          documentId: passage.documentId,
          dropboxFileId: passage.dropboxFileId,
          dropboxRevision: passage.dropboxRevision,
          displayPath: passage.displayPath,
          locator: passage.locator,
          passageHash: passage.excerptSha256,
          retrievalSignals: passage.signals,
          relationContributions: passage.relationContributions,
          independentEvidenceWeight:
            1 /
            (sourceHashCounts.get(
              sources.find((source) => source.documentId === passage.documentId)?.sourceChecksum ??
                "",
            ) ?? 1),
          ...(passage.openaiFileId ? { openaiFileId: passage.openaiFileId } : {}),
          ...(passage.openaiVectorStoreId ? { vectorStoreId: passage.openaiVectorStoreId } : {}),
        })),
        regexDatabaseSha256: run.regexDatabaseSha256,
        calibrationOverlaySha256,
        calibrationOverlayVersion,
        ontologyRuntimeSha256,
        ontologyComponents,
        contextualAnnotationVersion: run.contextAnnotationVersion,
        contextualAnnotationMethods: [run.contextAnnotationMethod],
        selectedSourcePostureFilters,
        selectedModalityFilters,
        queryExpansionProfile: run.queryExpansionProfile,
        regexScopes: run.regexScopes,
        regexCategories: run.regexCategories,
        sources,
        recipe: run.recipe,
        plan,
        synthesisSettings: {
          retrieval: run.retrievalConfiguration,
          model: run.modelConfiguration,
        },
        promptVersion: run.promptVersion,
        applicationVersion: run.applicationVersion,
        createdAt: run.createdAt.toISOString(),
        approvedAt: approvedAt.toISOString(),
        writtenAt: writtenAt.toISOString(),
        ...(run.artifactKind &&
        run.readingProtocolId &&
        run.readingProtocolVersion &&
        run.readingProtocolSha256 &&
        run.corpus17BindingSha256 &&
        run.readingPlanSha256 &&
        run.evidencePacketSha256 &&
        run.evidenceContentFingerprint &&
        run.methodTrace &&
        run.approvedByUserId
          ? {
              phase7: {
                artifact: {
                  kind: artifactKindSchema.parse(run.artifactKind),
                  title,
                  coverageMode: coverageModeSchema.parse(run.coverageMode),
                },
                readingProtocol: {
                  id: run.readingProtocolId,
                  version: run.readingProtocolVersion,
                  sha256: run.readingProtocolSha256,
                },
                corpus17BindingSha256: run.corpus17BindingSha256,
                readingPlanSha256: run.readingPlanSha256,
                evidencePacketSha256: run.evidencePacketSha256,
                evidenceContentFingerprint: run.evidenceContentFingerprint,
                methodTrace: {
                  conceptIds: run.methodTrace.conceptIds,
                  senseIds: run.methodTrace.senseIds,
                  relationIds: run.methodTrace.relationIds,
                  hyperedgeIds: run.methodTrace.hyperedgeIds,
                  recursionIds: run.methodTrace.recursionIds,
                  coverage: run.methodTrace.coverage,
                  validationIssueCodes: validationIssueCodeSchema
                    .array()
                    .parse(run.methodTrace.validationIssueCodes),
                  repairCount: run.methodTrace.repairCount,
                },
                approval: {
                  runId: run.id,
                  approvedByUserRef: run.approvedByUserId,
                  approvedAt: approvedAt.toISOString(),
                },
              },
            }
          : {}),
      });

    // Validate every provenance invariant before acquiring credentials or performing a Dropbox
    // write. The provisional revision is replaced with Dropbox's exact returned revision below.
    buildManifest(artifactRevision ?? "pending-write-preflight");
    const adapter = await getTenantDropboxAdapter({
      db,
      tenantId: session.tenantId,
      connectionId: run.outputConnectionId,
      config: getProductionDropboxConfig(),
    });
    if (!artifactRevision) {
      const uploaded = await uploadArtifactIdempotently(adapter, {
        outputRoot: run.outputPath,
        targetPath: artifactPath,
        sourceRoots: sourceRoots.map((root) => root.path),
        contents: new TextEncoder().encode(finalMarkdown),
      });
      artifactRevision = uploaded.revision;
      artifactDropboxFileId = uploaded.id;
    }
    const manifest = buildManifest(artifactRevision);
    const manifestJson = serializeProvenanceManifest(manifest);
    const artifact =
      existingArtifact ??
      (await repository.registerApprovedOutput({
        synthesisRunId: run.id,
        outputRootId: run.outputRootId,
        format: "markdown",
        writeIdempotencyKey: sha256(`${session.tenantId}:${run.id}:${artifactPath}`),
        outputPath: artifactPath,
        outputSha256: sha256(finalMarkdown),
        manifestPath,
        manifestSha256: sha256(manifestJson),
        byteSize: Buffer.byteLength(finalMarkdown, "utf8"),
      }));
    await db
      .update(outputArtifacts)
      .set({
        status: "writing",
        outputDropboxFileId: artifactDropboxFileId,
        outputDropboxRevision: artifactRevision,
        errorCode: null,
        errorMessage: null,
      })
      .where(
        and(eq(outputArtifacts.tenantId, session.tenantId), eq(outputArtifacts.id, artifact.id)),
      );
    try {
      const uploadedManifest = await uploadArtifactIdempotently(adapter, {
        outputRoot: run.outputPath,
        targetPath: manifestPath,
        sourceRoots: sourceRoots.map((root) => root.path),
        contents: new TextEncoder().encode(manifestJson),
      });
      const [artifactReadback, manifestReadback] = await Promise.all([
        adapter.downloadFile({
          pathOrId: artifactPath,
          expectedRevision: artifactRevision,
          maxBytes: Buffer.byteLength(finalMarkdown, "utf8"),
        }),
        adapter.downloadFile({
          pathOrId: manifestPath,
          expectedRevision: uploadedManifest.revision,
          maxBytes: Buffer.byteLength(manifestJson, "utf8"),
        }),
      ]);
      if (
        sha256(artifactReadback.bytes) !== sha256(finalMarkdown) ||
        sha256(manifestReadback.bytes) !== sha256(manifestJson)
      ) {
        throw new Error("Dropbox read-back did not match the approved artifact bytes.");
      }
      await db.transaction(async (transaction) => {
        await transaction
          .update(outputArtifacts)
          .set({
            status: "written",
            outputDropboxFileId: artifactDropboxFileId,
            outputDropboxRevision: artifactRevision,
            manifestDropboxFileId: uploadedManifest.id,
            manifestDropboxRevision: uploadedManifest.revision,
            writtenAt,
            errorCode: null,
            errorMessage: null,
          })
          .where(
            and(
              eq(outputArtifacts.tenantId, session.tenantId),
              eq(outputArtifacts.id, artifact.id),
            ),
          );
        await transaction
          .update(synthesisRuns)
          .set({ status: "completed", completedAt: writtenAt })
          .where(and(eq(synthesisRuns.tenantId, session.tenantId), eq(synthesisRuns.id, run.id)));
        await transaction.insert(auditEvents).values({
          tenantId: session.tenantId,
          actorUserId: session.userId,
          action: "synthesis.saved_to_dropbox",
          resourceType: "synthesis_run",
          resourceId: run.id,
          details: {
            outputArtifactId: artifact.id,
            artifactReadbackVerified: true,
            manifestReadbackVerified: true,
          },
        });
      });
      return NextResponse.json({
        id: run.id,
        recipe: run.recipe,
        title,
        markdown: finalMarkdown,
        sourceIds: sources.map((source) => source.documentId),
        citations: [],
        status: "completed",
        createdAt: run.createdAt.toISOString(),
        artifactPath,
        manifestPath,
        artifactRevision,
        provenance: manifest,
      });
    } catch (error) {
      await db
        .update(outputArtifacts)
        .set({
          status: "failed",
          errorCode: "manifest_write_failed",
          errorMessage: "Dropbox did not confirm the provenance manifest write.",
        })
        .where(
          and(eq(outputArtifacts.tenantId, session.tenantId), eq(outputArtifacts.id, artifact.id)),
        );
      throw new Error("Dropbox could not complete the approved artifact write.", {
        cause: error,
      });
    }
  } catch (error) {
    return jsonError(error);
  }
}

function normalizeHistoricalSourcePostureFilter(value: string): string {
  return value === "cultural_or_linguistic_usage" ? "cultural_or_linguistic" : value;
}

function normalizeHistoricalModalityFilter(value: string): string {
  if (value === "conditional/subjunctive") return "conditional_or_subjunctive";
  if (value === "quoted/attributed") return "quoted_or_attributed";
  return value;
}

/**
 * Dropbox create-only writes can succeed even when the response is lost. A retry adopts an
 * existing target only after downloading and hashing the exact bytes, making the approval action
 * recoverable without ever overwriting an unrelated artifact.
 */
async function uploadArtifactIdempotently(
  adapter: DropboxAdapter,
  input: DropboxUploadInput,
): Promise<DropboxFileEntry> {
  try {
    return await adapter.uploadArtifact(input);
  } catch (error) {
    if (!(error instanceof DropboxAdapterError) || error.code !== "path_conflict") throw error;
    const existing = await adapter.downloadFile({
      pathOrId: input.targetPath,
      maxBytes: input.contents.byteLength,
    });
    if (
      existing.bytes.byteLength !== input.contents.byteLength ||
      sha256(existing.bytes) !== sha256(input.contents)
    ) {
      throw new Error("The Dropbox target already exists with different content.", {
        cause: error,
      });
    }
    return existing.metadata;
  }
}

function titleFromPlan(plan: Record<string, unknown> | null, recipe: string): string {
  const title = plan?.title;
  if (typeof title === "string" && title.trim()) return title.trim();
  return recipe
    .split("_")
    .map((word) => word.charAt(0).toLocaleUpperCase("en-US") + word.slice(1))
    .join(" ");
}

function phase7Provenance(run: {
  artifactKind: string | null;
  coverageMode: string;
  readingProtocolId: string | null;
  readingProtocolVersion: string | null;
  readingProtocolSha256: string | null;
  corpus17BindingSha256: string | null;
  readingPlanSha256: string | null;
  evidencePacketSha256: string | null;
  evidenceContentFingerprint: string | null;
  methodTrace: unknown;
}): Record<string, unknown> | null {
  if (!run.readingProtocolId) return null;
  return {
    artifactKind: run.artifactKind,
    coverageMode: run.coverageMode,
    readingProtocol: {
      id: run.readingProtocolId,
      version: run.readingProtocolVersion,
      sha256: run.readingProtocolSha256,
    },
    corpus17BindingSha256: run.corpus17BindingSha256,
    readingPlanSha256: run.readingPlanSha256,
    evidencePacketSha256: run.evidencePacketSha256,
    evidenceContentFingerprint: run.evidenceContentFingerprint,
    methodTrace: run.methodTrace,
  };
}
