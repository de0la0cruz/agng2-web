import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";

import {
  GroundingValidationError,
  OpenAIGroundedAnswerValidationError,
  OpenAIResponseStatusError,
  assignEvidenceCoverage,
  buildEvidencePacket,
  buildReadingPlan,
  corpus17BindingSchema,
  createAiAdapter,
  evidencePacketSchema,
  loadCorpus17ReadingProtocol,
  readingProtocolInstruction,
  type ArtifactKind,
  type AiAdapter,
  type Corpus17Binding,
  type CoverageMode,
  type EvidencePacket,
  type InspectableFileSearchResult,
  type OperationMetadata,
  type SourceBoundary,
} from "@agng/ai";
import {
  activeDocumentVersions,
  chatMessageCitations,
  chatMessages,
  chatThreads,
  createTenantRepository,
  corpusRoots,
  documentVersions,
  documents,
  dropboxConnections,
  loadActiveCorpus17Binding,
  normalizedDocuments,
  ontologyComponents,
  ontologySenses,
  openaiFileMappings,
  openaiVectorStores,
  passageContextAnnotations,
  regexCalibrationOverlays,
  regexCategories,
  regexTermHits,
  regexTerms,
  retrievalRuns,
  retrievedPassages,
  workspaceRuntimeProfiles,
  type Database,
  type NormalizedChunkLocator,
  type RunMetrics,
  type RetrievalSignalRecord,
  type UsageMetadata,
} from "@agng/db";
import {
  AUDITED_CORPUS_BOUNDARY_PROFILE,
  FIELD_MODULATION_OVERLAY_SHA256,
  FIELD_MODULATION_OVERLAY_VERSION,
  ONTOLOGY_DATABASE_SHA256,
} from "@agng/regex-ontology";
import {
  annotateContextualStatus,
  CONTEXTUAL_ANNOTATION_VERSION,
  contextualStatusAnnotationSchema,
  CorpusRetriever,
  detectTransitionContributions,
  expandCorpus17Relations,
  expandFieldModulationQuery,
  CORPUS17_QUERY_EXPANSION_PROFILE,
  modalityPolaritySchema,
  passageRelationContributions,
  sourcePostureSchema,
  type ContextualStatusAnnotation,
  type ModalityPolarity,
  type PassageInput,
  type SourcePosture,
} from "@agng/retrieval";
import {
  CURRENT_INGESTION_VERSION,
  citationFromPassage,
  parseServerEnv,
  renderCitationMarkers,
  sha256,
  type Citation,
  type RelationContribution,
  type RetrievedPassage,
} from "@agng/shared";

import type { LiveSession } from "./live-store";
import { serializeCitation } from "./mock-store";
import { groundHostedPassage, readNormalizedDocument } from "./normalized-storage";
import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "./ontology-runtime";

const DEFAULT_TUNING = {
  maxResults: 20,
  scoreThreshold: 0.15,
  ranker: "auto",
  embeddingWeight: 0.6,
  textWeight: 0.4,
} as const;
const MAX_REGEX_CANDIDATES = 200;
const TRUSTED_NORMALIZED_MARKER = /^<!-- AGNG_(?:SOURCE|LOCATOR) \{[^\r\n]*\} -->\r?\n?/gmu;

export interface SourceRow {
  tenantId: string;
  corpusRootId: string;
  documentId: string;
  documentVersionId: string;
  normalizedDocumentId: string;
  dropboxFileId: string;
  dropboxRevision: string;
  displayPath: string;
  extension: string;
  sourceChecksum: string;
  normalizedChecksum: string;
  ingestionVersion: string;
  storageLocator: string;
  locatorMap: Record<string, NormalizedChunkLocator>;
  openaiFileId: string;
  vectorStoreId: string;
  openaiVectorStoreId: string;
  contentEquivalenceGroupKey?: string;
  independentEvidenceWeight: number;
}

export interface ProductionRetrievalInput {
  query: string;
  documentIds: readonly string[];
  regexScope: string;
  categories: readonly string[];
  sourcePostures?: readonly SourcePosture[];
  modalityPolarities?: readonly ModalityPolarity[];
  artifactKind?: ArtifactKind;
  coverageMode?: CoverageMode;
  signal?: AbortSignal;
}

export interface ProductionRetrievalPhase7 {
  protocol: { id: string; version: string; promptVersion: string; sha256: string };
  bindingSha256: string;
  readingPlanSha256: string;
  evidencePacketSha256: string;
  evidenceContentFingerprint: string;
  readingPlan: Record<string, unknown>;
  evidencePacket: EvidencePacket;
}

export interface ProductionRetrievalResult {
  runId: string;
  sources: SourceRow[];
  documentVersionIds: string[];
  boundary: SourceBoundary;
  passages: RetrievedPassage[];
  citations: Citation[];
  contributors: { exact: number; regex: number; semantic: number };
  operation: SafeRetrievalOperation;
  contextualAnnotations: Record<string, ContextualStatusAnnotation>;
  phase7?: ProductionRetrievalPhase7;
  cached: boolean;
}

export interface SafeRetrievalOperation {
  model: string;
  durationMs: number;
  retryCount: number;
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  requestId?: string;
}

export interface PassageInspection {
  id: string;
  fusedRank: number;
  passageHash: string;
  source: {
    documentId: string;
    dropboxFileId: string;
    dropboxRevision: string;
    displayPath: string;
    sourceChecksum: string;
    normalizedChecksum: string;
  };
  locator: RetrievedPassage["locator"];
  context: string;
  signals: RetrievedPassage["signals"];
  regexMatches: RetrievedPassage["regexContributions"];
  transitionMatches: RetrievedPassage["transitionContributions"];
  relationMatches: RetrievedPassage["relationContributions"];
  contextualStatus?: ContextualStatusAnnotation;
}

export interface ProductionChatResult {
  answer: string;
  citations: ReturnType<typeof serializeCitation>[];
  insufficient: boolean;
  trace: { mode: "exact" | "regex" | "semantic"; title: string; detail: string }[];
  inspection: PassageInspection[];
  retrieval: {
    scope: string;
    categories: readonly string[];
    sourcePostures: readonly SourcePosture[];
    modalityPolarities: readonly ModalityPolarity[];
    queryExpansionProfile: string;
    runId: string;
    cached: boolean;
    operation: SafeRetrievalOperation;
    phase7?: Omit<ProductionRetrievalPhase7, "readingPlan" | "evidencePacket">;
  };
  generation: SafeRetrievalOperation;
}

export type GroundedChatFailureStage =
  | "request"
  | "retrieval"
  | "answer_generation"
  | "answer_validation"
  | "persistence";

export interface SafeGroundedChatFailure {
  error: string;
  code: string;
  stage: GroundedChatFailureStage;
  retryable: boolean;
  runId?: string;
  requestId?: string;
}

export class ProductionChatError extends Error {
  readonly failure: SafeGroundedChatFailure;

  constructor(failure: SafeGroundedChatFailure, options?: ErrorOptions) {
    super(failure.error, options);
    this.name = "ProductionChatError";
    this.failure = failure;
  }
}

export function toSafeGroundedChatFailure(error: unknown): SafeGroundedChatFailure {
  if (error instanceof ProductionChatError) return error.failure;
  return {
    error: "The grounded chat request could not be completed safely.",
    code: "grounded_chat_failed",
    stage: "request",
    retryable: false,
  };
}

export function createProductionAiAdapter(): AiAdapter {
  const env = parseServerEnv(process.env);
  if (env.MOCK_EXTERNAL_SERVICES) {
    throw new Error("The production AI adapter is disabled in mock mode.");
  }
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required in live mode.");
  return createAiAdapter({
    mockExternalServices: false,
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL,
  });
}

export async function runProductionRetrieval(
  db: Database,
  session: LiveSession,
  input: ProductionRetrievalInput,
  ai: AiAdapter = createProductionAiAdapter(),
): Promise<ProductionRetrievalResult> {
  input.signal?.throwIfAborted();
  const env = parseServerEnv(process.env);
  const documentIds = [...new Set(input.documentIds)].sort();
  if (documentIds.length === 0 || documentIds.length > 100) {
    throw new Error("Choose between 1 and 100 exact source documents.");
  }
  let sources = await loadAuthorizedSources(db, session.tenantId, documentIds);
  if (sources.length !== documentIds.length) {
    throw new Error(
      "A selected source is stale, unsearchable, or lacks an active hosted-file mapping.",
    );
  }
  const rootIds = new Set(sources.map((source) => source.corpusRootId));
  const vectorStoreIds = new Set(sources.map((source) => source.openaiVectorStoreId));
  const corpusRootId = sources[0]!.corpusRootId;
  const openaiVectorStoreId = sources[0]!.openaiVectorStoreId;
  const boundary: SourceBoundary = {
    tenantId: session.tenantId,
    corpusRootId,
    vectorStoreId: openaiVectorStoreId,
    corpusRootIds: [...rootIds].sort(),
    vectorStoreIds: [...vectorStoreIds].sort(),
    selectedDocumentIds: documentIds,
    authorizedFiles: sources.map((source) => ({
      documentId: source.documentId,
      dropboxRevision: source.dropboxRevision,
      openaiFileId: source.openaiFileId,
      corpusRootId: source.corpusRootId,
      vectorStoreId: source.openaiVectorStoreId,
    })),
  };
  const categories = [...new Set(input.categories)].sort();
  const sourcePostures = [...new Set(input.sourcePostures ?? [])].sort();
  const modalityPolarities = [...new Set(input.modalityPolarities ?? [])].sort();
  const phase7Setup = await loadPhase7Setup({
    db,
    tenantId: session.tenantId,
    sources,
    query: input.query,
    ...(input.artifactKind ? { artifactKind: input.artifactKind } : {}),
    coverageMode: input.coverageMode ?? "focused",
    regexScope: input.regexScope,
    categories,
    sourcePostures,
    modalityPolarities,
    model: env.OPENAI_MODEL,
  });
  if (phase7Setup) {
    const sourceByDocumentId = new Map(sources.map((source) => [source.documentId, source]));
    sources = phase7Setup.binding.entries.flatMap((entry) => {
      const source = sourceByDocumentId.get(entry.document.documentId);
      return source ? [source] : [];
    });
    if (sources.length !== documentIds.length) {
      throw new Error("The selected Corpus-18 sources could not be ordered by the active binding.");
    }
  }
  const fieldExpansion = expandFieldModulationQuery(input.query);
  const relationExpansion = expandCorpus17Relations(input.query);
  const queryExpansion = {
    profile: CORPUS17_QUERY_EXPANSION_PROFILE,
    field: fieldExpansion,
    relations: relationExpansion.relationContributions,
    semanticQuery:
      relationExpansion.relationContributions.length === 0
        ? fieldExpansion.semanticQuery
        : `${fieldExpansion.semanticQuery}\n${relationExpansion.semanticQuery}`.slice(0, 8_000),
  };
  const revisions = sources.map((source) => ({
    documentId: source.documentId,
    revision: source.dropboxRevision,
    normalizedChecksum: source.normalizedChecksum,
    ingestionVersion: source.ingestionVersion,
  }));
  const sourceSetHash = sha256(JSON.stringify(revisions));
  const retrievalConfiguration = {
    tuning: DEFAULT_TUNING,
    maxPerDocument: 5,
    regexScope: input.regexScope,
    categories,
    calibrationOverlay: {
      version: FIELD_MODULATION_OVERLAY_VERSION,
      sha256: FIELD_MODULATION_OVERLAY_SHA256,
    },
    ontologyRuntime: {
      sha256: RUNTIME_ONTOLOGY.runtimeChecksum,
      components: ONTOLOGY_COMPONENTS,
    },
    contentEquivalence: sources.map((source) => ({
      documentId: source.documentId,
      groupKey: source.contentEquivalenceGroupKey ?? null,
      independentEvidenceWeight: source.independentEvidenceWeight,
    })),
    contextualAnnotation: {
      version: CONTEXTUAL_ANNOTATION_VERSION,
      method: "deterministic_rules",
      sourcePostures,
      modalityPolarities,
    },
    queryExpansion,
    ...(phase7Setup
      ? {
          phase7: {
            protocol: {
              id: phase7Setup.protocol.protocol.protocol_id,
              version: phase7Setup.protocol.protocol.version,
              promptVersion: phase7Setup.protocol.protocol.prompt_version,
              sha256: phase7Setup.protocol.checksum,
            },
            bindingSha256: phase7Setup.bindingSha256,
            readingPlan: phase7Setup.readingPlan.plan,
            readingPlanSha256: phase7Setup.readingPlan.sha256,
            coverageMode: input.coverageMode ?? "focused",
          },
        }
      : {}),
  };
  const toolConfiguration = { fileSearch: true, includeResults: true, boundaryVersion: "v2" };
  const cacheKey = sha256(
    JSON.stringify({
      tenantId: session.tenantId,
      corpusRootId,
      corpusRootIds: [...rootIds].sort(),
      revisions,
      query: input.query.normalize("NFC").trim(),
      ontology: {
        runtime: RUNTIME_ONTOLOGY.runtimeChecksum,
        components: ONTOLOGY_COMPONENTS,
      },
      retrievalConfiguration,
      toolConfiguration,
      model: env.OPENAI_MODEL,
    }),
  );
  const now = new Date();
  const [inserted] = await db
    .insert(retrievalRuns)
    .values({
      tenantId: session.tenantId,
      corpusRootId,
      requestedByUserId: session.userId,
      queryText: input.query,
      queryHash: sha256(input.query.normalize("NFC").trim()),
      sourceSetHash,
      regexDatabaseSha256: ONTOLOGY_DATABASE_SHA256,
      calibrationOverlaySha256: FIELD_MODULATION_OVERLAY_SHA256,
      calibrationOverlayVersion: FIELD_MODULATION_OVERLAY_VERSION,
      ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
      ontologyComponents: [...ONTOLOGY_COMPONENTS],
      ...(phase7Setup
        ? {
            readingProtocolId: phase7Setup.protocol.protocol.protocol_id,
            readingProtocolVersion: phase7Setup.protocol.protocol.version,
            readingProtocolSha256: phase7Setup.protocol.checksum,
            corpus17BindingSha256: phase7Setup.bindingSha256,
            readingPlanSha256: phase7Setup.readingPlan.sha256,
          }
        : {}),
      contextAnnotationVersion: CONTEXTUAL_ANNOTATION_VERSION,
      contextAnnotationMethod: "deterministic_rules",
      sourcePostureFilters: sourcePostures,
      polarityFilters: modalityPolarities,
      queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
      regexScopes: [input.regexScope],
      regexCategories: categories,
      retrievalModes: ["exact", "regex", "semantic"],
      retrievalConfig: retrievalConfiguration,
      configHash: sha256(JSON.stringify(retrievalConfiguration)),
      model: env.OPENAI_MODEL,
      toolConfigurationHash: sha256(JSON.stringify(toolConfiguration)),
      cacheKey,
      status: "running",
      createdAt: now,
    })
    .onConflictDoNothing({ target: [retrievalRuns.tenantId, retrievalRuns.cacheKey] })
    .returning({ id: retrievalRuns.id });

  let runId = inserted?.id;
  const cached = false;
  if (!runId) {
    const [existing] = await db
      .select({
        id: retrievalRuns.id,
        status: retrievalRuns.status,
        model: retrievalRuns.model,
        metrics: retrievalRuns.metrics,
        retrievalConfig: retrievalRuns.retrievalConfig,
      })
      .from(retrievalRuns)
      .where(
        and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.cacheKey, cacheKey)),
      )
      .limit(1);
    if (!existing) throw new Error("The retrieval cache identity could not be resolved.");
    runId = existing.id;
    if (existing.status === "completed") {
      const passages = await loadPersistedPassages(db, session.tenantId, runId, sources);
      const contextualAnnotations = await loadPersistedAnnotations(db, session.tenantId, runId);
      const storedPhase7 = phase7FromStoredConfiguration(existing.retrievalConfig);
      return {
        runId,
        sources,
        documentVersionIds: sources.map((source) => source.documentVersionId),
        boundary,
        passages,
        citations: passages.map(citationFromPassage),
        contributors: contributorCounts(passages),
        operation: operationFromMetrics(existing.model, existing.metrics),
        contextualAnnotations,
        ...(storedPhase7 ? { phase7: storedPhase7 } : {}),
        cached: true,
      };
    }
    if (existing.status === "running") {
      throw new Error("An identical retrieval is already running. Retry shortly.");
    }
    await db
      .update(retrievalRuns)
      .set({
        status: "running",
        errorCode: null,
        errorMessage: null,
        resultCount: 0,
        completedAt: null,
      })
      .where(and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.id, runId)));
    await db
      .delete(passageContextAnnotations)
      .where(
        and(
          eq(passageContextAnnotations.tenantId, session.tenantId),
          eq(passageContextAnnotations.retrievalRunId, runId),
        ),
      );
    await db
      .delete(retrievedPassages)
      .where(
        and(
          eq(retrievedPassages.tenantId, session.tenantId),
          eq(retrievedPassages.retrievalRunId, runId),
        ),
      );
  }

  const startedAt = Date.now();
  try {
    const repository = createTenantRepository(db, session.tenantId);
    await repository.freezeRetrievalSources(
      runId,
      sources.map((source) => source.documentVersionId),
    );
    input.signal?.throwIfAborted();
    const [semanticTrace, regexCandidates] = await Promise.all([
      ai.retrieve(
        {
          boundary,
          query: queryExpansion.semanticQuery,
          tuning: DEFAULT_TUNING,
        },
        input.signal,
      ),
      loadRegexCandidates(
        db,
        session.tenantId,
        sources,
        input.regexScope,
        categories,
        relationExpansion.relationContributions,
      ),
    ]);
    const semanticCandidates = await groundSemanticResults(
      semanticTrace.results,
      sources,
      relationExpansion.relationContributions,
    );
    const retriever = new CorpusRetriever(
      { searchPassages: async () => [] },
      { searchPassages: async () => regexCandidates },
      { search: async () => semanticCandidates },
    );
    const merged = await retriever.retrieve({
      tenantId: session.tenantId,
      corpusRootId,
      corpusRootIds: [...rootIds].sort(),
      selectedDocumentIds: documentIds,
      query: input.query,
      maxResults: DEFAULT_TUNING.maxResults,
      scoreThreshold: DEFAULT_TUNING.scoreThreshold,
      metadata: { query: input.query.slice(0, 500) },
      regexScope: input.regexScope,
      regexCategories: categories,
      sourcePostureFilters: sourcePostures,
      modalityPolarityFilters: modalityPolarities,
      queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
      maxPerDocument: 5,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const sourceByDocument = new Map(sources.map((source) => [source.documentId, source]));
    if (merged.passages.length > 0) {
      await db.insert(retrievedPassages).values(
        merged.passages.map((passage) => {
          const source = sourceByDocument.get(passage.document.documentId);
          if (!source) throw new Error("A merged passage escaped the authorized source set.");
          return {
            id: passage.id,
            tenantId: session.tenantId,
            retrievalRunId: runId,
            documentId: source.documentId,
            documentVersionId: source.documentVersionId,
            normalizedDocumentId: source.normalizedDocumentId,
            primaryMode: passage.signals[0]?.mode ?? "semantic",
            fusedRank: passage.fusedRank,
            signals: passage.signals.map(compactSignal),
            regexContributions: passage.regexContributions,
            transitionContributions: passage.transitionContributions,
            relationContributions: passage.relationContributions,
            excerpt: passage.excerpt,
            excerptSha256: passage.excerptHash,
            locator: passage.locator,
            dropboxFileId: source.dropboxFileId,
            dropboxRevision: source.dropboxRevision,
            displayPath: source.displayPath,
            sourceSha256: source.sourceChecksum,
            normalizedSha256: source.normalizedChecksum,
            ...(passage.openaiFileId ? { openaiFileId: passage.openaiFileId } : {}),
            ...(passage.vectorStoreId ? { openaiVectorStoreId: passage.vectorStoreId } : {}),
          };
        }),
      );
    }
    await persistContextualAnnotations({
      db,
      tenantId: session.tenantId,
      runId,
      passages: merged.passages,
      sources: sourceByDocument,
      annotations: merged.contextualAnnotations,
    });
    let phase7: ProductionRetrievalPhase7 | undefined;
    let finalRetrievalConfiguration: Record<string, unknown> = retrievalConfiguration;
    if (phase7Setup) {
      const citations = merged.passages.map(citationFromPassage);
      const relations = uniqueRelations(
        merged.passages,
        phase7Setup.protocol.protocol.default_limits.maximum_graph_records,
      );
      const conceptIds = [
        ...new Set(
          merged.passages.flatMap((passage) => [
            ...passage.regexContributions.flatMap((contribution) =>
              contribution.stableConceptId ? [contribution.stableConceptId] : [],
            ),
            ...passage.relationContributions.flatMap((relation) => [
              ...(relation.sourceConceptId ? [relation.sourceConceptId] : []),
              ...(relation.targetConceptId ? [relation.targetConceptId] : []),
              ...(relation.endpointConceptIds ?? []),
            ]),
          ]),
        ),
      ].sort();
      const senseIds =
        conceptIds.length === 0
          ? []
          : (
              await db
                .select({ id: ontologySenses.stableSenseId })
                .from(ontologySenses)
                .where(inArray(ontologySenses.stableConceptId, conceptIds))
                .orderBy(asc(ontologySenses.stableSenseId))
            ).map((row) => row.id);
      const citedVersionIds = new Set(
        merged.passages.map((passage) => {
          const source = sources.find(
            (candidate) => candidate.documentId === passage.document.documentId,
          );
          if (!source) throw new Error("A retained passage escaped the frozen source binding.");
          return source.documentVersionId;
        }),
      );
      const channelsByDocumentVersion = new Map<string, Array<"exact" | "regex" | "semantic">>();
      for (const passage of merged.passages) {
        const source = sources.find(
          (candidate) => candidate.documentId === passage.document.documentId,
        );
        if (!source) throw new Error("A retained passage escaped the frozen source binding.");
        const channels = channelsByDocumentVersion.get(source.documentVersionId) ?? [];
        channels.push(...passage.signals.map((signal) => signal.mode));
        channelsByDocumentVersion.set(source.documentVersionId, [...new Set(channels)]);
      }
      const builtPacket = buildEvidencePacket({
        schemaVersion: "agng-evidence-packet-v1",
        readingPlanSha256: phase7Setup.readingPlan.sha256,
        passages: citations,
        conceptIds,
        senseIds,
        relations,
        hyperedgeIds: [
          ...new Set(
            relations.flatMap((relation) => (relation.hyperedgeId ? [relation.hyperedgeId] : [])),
          ),
        ].sort(),
        recursionIds: [],
        distinctionIds: [],
        contextualAnnotations: merged.contextualAnnotations,
        contentEquivalence: phase7Setup.binding.entries
          .filter((entry) => documentIds.includes(entry.document.documentId))
          .map((entry) => ({
            corpusId: entry.corpusId,
            groupKey: entry.contentEquivalenceGroupKey,
            independentEvidenceWeight: entry.independentEvidenceWeight,
          })),
        coverage: assignEvidenceCoverage({
          binding: phase7Setup.binding,
          citedDocumentVersionIds: citedVersionIds,
          retrievalCompleted: true,
          coverageMode: input.coverageMode ?? "focused",
          channelsByDocumentVersion,
        }).filter((entry) =>
          phase7Setup.binding.entries.some(
            (bindingEntry) =>
              bindingEntry.corpusId === entry.corpusId &&
              documentIds.includes(bindingEntry.document.documentId),
          ),
        ),
        guardrails: [
          phase7Setup.protocol.protocol.model_contract,
          ...new Set(
            relations.flatMap((relation) => (relation.guardrail ? [relation.guardrail] : [])),
          ),
        ],
      });
      phase7 = {
        protocol: {
          id: phase7Setup.protocol.protocol.protocol_id,
          version: phase7Setup.protocol.protocol.version,
          promptVersion: phase7Setup.protocol.protocol.prompt_version,
          sha256: phase7Setup.protocol.checksum,
        },
        bindingSha256: phase7Setup.bindingSha256,
        readingPlanSha256: phase7Setup.readingPlan.sha256,
        evidencePacketSha256: builtPacket.sha256,
        evidenceContentFingerprint: builtPacket.contentFingerprint,
        readingPlan: phase7Setup.readingPlan.plan,
        evidencePacket: builtPacket.packet,
      };
      finalRetrievalConfiguration = {
        ...retrievalConfiguration,
        phase7: {
          ...(retrievalConfiguration.phase7 as Record<string, unknown>),
          evidencePacket: builtPacket.packet,
          evidencePacketSha256: builtPacket.sha256,
          evidenceContentFingerprint: builtPacket.contentFingerprint,
        },
      };
    }
    const openaiRequestId = semanticTrace.operation.requestId ?? semanticTrace.operation.responseId;
    await db
      .update(retrievalRuns)
      .set({
        status: "completed",
        resultCount: merged.passages.length,
        metrics: {
          retrievedPassages: merged.passages.length,
          durationMs: Date.now() - startedAt,
          providerDurationMs: semanticTrace.operation.durationMs,
          retries: semanticTrace.operation.retryCount,
          failures: 0,
          ...compactAiUsage(semanticTrace.operation.usage),
          ...(openaiRequestId === undefined ? {} : { openaiRequestId }),
        },
        completedAt: new Date(),
        retrievalConfig: finalRetrievalConfiguration,
        configHash: sha256(JSON.stringify(finalRetrievalConfiguration)),
        ...(phase7
          ? {
              evidencePacketSha256: phase7.evidencePacketSha256,
              evidenceContentFingerprint: phase7.evidenceContentFingerprint,
            }
          : {}),
      })
      .where(and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.id, runId)));
    return {
      runId,
      sources,
      documentVersionIds: sources.map((source) => source.documentVersionId),
      boundary,
      passages: merged.passages,
      citations: merged.passages.map(citationFromPassage),
      contributors: merged.contributors,
      operation: toSafeRetrievalOperation(semanticTrace.operation),
      contextualAnnotations: merged.contextualAnnotations,
      ...(phase7 ? { phase7 } : {}),
      cached,
    };
  } catch (error) {
    await db
      .update(retrievalRuns)
      .set({
        status: input.signal?.aborted ? "cancelled" : "failed",
        errorCode: input.signal?.aborted ? "cancelled" : "retrieval_failed",
        errorMessage: safeRetrievalErrorMessage(error),
        completedAt: new Date(),
        metrics: { durationMs: Date.now() - startedAt, failures: 1 },
      })
      .where(and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.id, runId)));
    throw error;
  }
}

export async function answerProductionQuestion(
  db: Database,
  session: LiveSession,
  input: ProductionRetrievalInput,
): Promise<ProductionChatResult> {
  const ai = createProductionAiAdapter();
  let retrieval: ProductionRetrievalResult;
  try {
    retrieval = await runProductionRetrieval(db, session, input, ai);
  } catch (error) {
    throw new ProductionChatError(
      {
        error: "Grounded retrieval failed before answer generation.",
        code: "grounded_retrieval_failed",
        stage: "retrieval",
        retryable: false,
      },
      { cause: error },
    );
  }
  let answered: Awaited<ReturnType<AiAdapter["answer"]>>;
  try {
    answered = await ai.answer(
      {
        boundary: retrieval.boundary,
        question: input.query,
        evidence: retrieval.citations,
        tuning: DEFAULT_TUNING,
        maxOutputTokens: 8_192,
        ...(retrieval.phase7
          ? { applicationInstructions: readingProtocolInstruction(loadCorpus17ReadingProtocol()) }
          : {}),
      },
      input.signal,
    );
  } catch (error) {
    if (error instanceof OpenAIGroundedAnswerValidationError) {
      try {
        await persistGroundedAnswerValidationFailure(db, session, retrieval, input.query, error);
      } catch (persistenceError) {
        const requestId = error.operation.requestId ?? error.operation.responseId;
        throw new ProductionChatError(
          {
            error: "The invalid provider answer could not be preserved for private diagnosis.",
            code: "chat_validation_failure_persistence_failed",
            stage: "persistence",
            retryable: false,
            runId: retrieval.runId,
            ...(requestId ? { requestId } : {}),
          },
          { cause: persistenceError },
        );
      }
    }
    throw answerFailure(error, retrieval.runId);
  }
  const rendered = renderCitationMarkers(answered.answer.answerMarkdown, answered.citations);
  try {
    await db.transaction(async (transaction) => {
      await transaction
        .update(retrievalRuns)
        .set({ errorCode: null, errorMessage: null })
        .where(
          and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.id, retrieval.runId)),
        );
      const [thread] = await transaction
        .insert(chatThreads)
        .values({
          tenantId: session.tenantId,
          corpusRootId: retrieval.boundary.corpusRootId,
          createdByUserId: session.userId,
          title: input.query.slice(0, 160),
        })
        .returning({ id: chatThreads.id });
      if (!thread) throw new Error("The chat thread could not be recorded.");
      await transaction.insert(chatMessages).values({
        tenantId: session.tenantId,
        threadId: thread.id,
        role: "user",
        content: input.query,
      });
      const [assistant] = await transaction
        .insert(chatMessages)
        .values({
          tenantId: session.tenantId,
          threadId: thread.id,
          retrievalRunId: retrieval.runId,
          role: "assistant",
          content: rendered,
          model: answered.operation.model,
          openaiRequestId: answered.operation.requestId ?? answered.operation.responseId,
          usage: compactAiUsage(answered.operation.usage),
          durationMs: answered.operation.durationMs,
          retryCount: answered.operation.retryCount,
        })
        .returning({ id: chatMessages.id });
      if (!assistant) throw new Error("The assistant message could not be recorded.");
      if (answered.citations.length > 0) {
        await transaction.insert(chatMessageCitations).values(
          answered.citations.map((citation, ordinal) => ({
            tenantId: session.tenantId,
            chatMessageId: assistant.id,
            retrievalRunId: retrieval.runId,
            retrievedPassageId: citation.passageId,
            marker: `[CIT:${citation.id}]`,
            displayText: serializeCitation(citation).display,
            ordinal,
          })),
        );
      }
    });
  } catch (error) {
    const requestId = answered.operation.requestId ?? answered.operation.responseId;
    throw new ProductionChatError(
      {
        error: "The grounded answer was generated but could not be recorded atomically.",
        code: "grounded_answer_persistence_failed",
        stage: "persistence",
        retryable: false,
        runId: retrieval.runId,
        ...(requestId ? { requestId } : {}),
      },
      { cause: error },
    );
  }
  return {
    answer: rendered,
    citations: answered.citations.map(serializeCitation),
    insufficient: answered.answer.evidenceStatus === "insufficient",
    trace: [
      {
        mode: "exact",
        title: "Authorized source boundary",
        detail: `${retrieval.sources.length} exact active Dropbox revisions; no inferred files added`,
      },
      {
        mode: "regex",
        title: "Regex ontology",
        detail: `${retrieval.contributors.regex} bounded ontology passages contributed`,
      },
      {
        mode: "semantic",
        title: "OpenAI file_search",
        detail: `${retrieval.contributors.semantic} hosted passages retained after the exact document filter`,
      },
    ],
    inspection: retrieval.passages.map((passage) =>
      toPassageInspection(passage, retrieval.contextualAnnotations[passage.id]),
    ),
    retrieval: {
      scope: input.regexScope,
      categories: input.categories,
      sourcePostures: input.sourcePostures ?? [],
      modalityPolarities: input.modalityPolarities ?? [],
      queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
      runId: retrieval.runId,
      cached: retrieval.cached,
      operation: retrieval.operation,
      ...(retrieval.phase7
        ? {
            phase7: {
              protocol: retrieval.phase7.protocol,
              bindingSha256: retrieval.phase7.bindingSha256,
              readingPlanSha256: retrieval.phase7.readingPlanSha256,
              evidencePacketSha256: retrieval.phase7.evidencePacketSha256,
              evidenceContentFingerprint: retrieval.phase7.evidenceContentFingerprint,
            },
          }
        : {}),
    },
    generation: toSafeRetrievalOperation(answered.operation),
  };
}

async function persistGroundedAnswerValidationFailure(
  db: Database,
  session: LiveSession,
  retrieval: ProductionRetrievalResult,
  query: string,
  error: OpenAIGroundedAnswerValidationError,
): Promise<void> {
  const requestId = error.operation.requestId ?? error.operation.responseId;
  const safeCounts = Object.fromEntries(
    Object.entries(error.issueCounts).sort(([left], [right]) => left.localeCompare(right)),
  );
  const safeSummary = Object.entries(safeCounts)
    .map(([code, count]) => `${code}=${count}`)
    .join(", ");
  await db.transaction(async (transaction) => {
    const [existing] = await transaction
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.tenantId, session.tenantId),
          eq(chatMessages.retrievalRunId, retrieval.runId),
          eq(chatMessages.role, "system"),
        ),
      )
      .limit(1);
    if (!existing) {
      const [thread] = await transaction
        .insert(chatThreads)
        .values({
          tenantId: session.tenantId,
          corpusRootId: retrieval.boundary.corpusRootId,
          createdByUserId: session.userId,
          title: query.slice(0, 160),
        })
        .returning({ id: chatThreads.id });
      if (!thread) throw new Error("The failed Chat thread could not be recorded.");
      await transaction.insert(chatMessages).values({
        tenantId: session.tenantId,
        threadId: thread.id,
        role: "user",
        content: query,
      });
      await transaction.insert(chatMessages).values({
        tenantId: session.tenantId,
        threadId: thread.id,
        retrievalRunId: retrieval.runId,
        role: "system",
        content: JSON.stringify({
          schemaVersion: "agng-private-grounding-failure-v1",
          safeIssueCounts: safeCounts,
          privateProviderOutput: error.privateOutput,
        }),
        model: error.operation.model,
        openaiRequestId: requestId,
        usage: compactAiUsage(error.operation.usage),
        durationMs: error.operation.durationMs,
        retryCount: error.operation.retryCount,
      });
    }
    await transaction
      .update(retrievalRuns)
      .set({
        errorCode: "chat_citation_validation_failed",
        errorMessage: `Grounded answer failed the citation audit (${safeSummary || "other_grounding_issue=1"}).`,
      })
      .where(
        and(eq(retrievalRuns.tenantId, session.tenantId), eq(retrievalRuns.id, retrieval.runId)),
      );
  });
}

/** Rehydrates the owner's latest committed answer without making a provider request. */
export async function loadLatestProductionChatResult(
  db: Database,
  session: LiveSession,
): Promise<ProductionChatResult | null> {
  const [message] = await db
    .select({
      id: chatMessages.id,
      retrievalRunId: chatMessages.retrievalRunId,
      answer: chatMessages.content,
      model: chatMessages.model,
      requestId: chatMessages.openaiRequestId,
      usage: chatMessages.usage,
      durationMs: chatMessages.durationMs,
      retryCount: chatMessages.retryCount,
    })
    .from(chatMessages)
    .innerJoin(
      chatThreads,
      and(
        eq(chatThreads.tenantId, chatMessages.tenantId),
        eq(chatThreads.id, chatMessages.threadId),
      ),
    )
    .where(
      and(
        eq(chatMessages.tenantId, session.tenantId),
        eq(chatThreads.createdByUserId, session.userId),
        eq(chatMessages.role, "assistant"),
        isNotNull(chatMessages.retrievalRunId),
      ),
    )
    .orderBy(desc(chatMessages.createdAt))
    .limit(1);
  if (!message?.retrievalRunId) return null;

  const [run] = await db
    .select({
      id: retrievalRuns.id,
      model: retrievalRuns.model,
      metrics: retrievalRuns.metrics,
      regexScopes: retrievalRuns.regexScopes,
      regexCategories: retrievalRuns.regexCategories,
      sourcePostures: retrievalRuns.sourcePostureFilters,
      modalityPolarities: retrievalRuns.polarityFilters,
      retrievalConfig: retrievalRuns.retrievalConfig,
    })
    .from(retrievalRuns)
    .where(
      and(
        eq(retrievalRuns.tenantId, session.tenantId),
        eq(retrievalRuns.id, message.retrievalRunId),
      ),
    )
    .limit(1);
  if (!run) return null;

  const passageRows = await db
    .select({ documentId: retrievedPassages.documentId })
    .from(retrievedPassages)
    .where(
      and(
        eq(retrievedPassages.tenantId, session.tenantId),
        eq(retrievedPassages.retrievalRunId, run.id),
      ),
    );
  const documentIds = [...new Set(passageRows.map((row) => row.documentId))];
  const sources = await loadAuthorizedSources(db, session.tenantId, documentIds);
  if (sources.length !== documentIds.length) return null;
  const passages = await loadPersistedPassages(db, session.tenantId, run.id, sources);
  const contextualAnnotations = await loadPersistedAnnotations(db, session.tenantId, run.id);
  const citationRows = await db
    .select({ passageId: chatMessageCitations.retrievedPassageId })
    .from(chatMessageCitations)
    .where(
      and(
        eq(chatMessageCitations.tenantId, session.tenantId),
        eq(chatMessageCitations.chatMessageId, message.id),
      ),
    )
    .orderBy(asc(chatMessageCitations.ordinal));
  const passagesById = new Map(passages.map((passage) => [passage.id, passage]));
  const citations = citationRows.flatMap((row) => {
    const passage = passagesById.get(row.passageId);
    return passage ? [citationFromPassage(passage)] : [];
  });
  const contributors = contributorCounts(passages);
  const phase7 = phase7FromStoredConfiguration(run.retrievalConfig);
  const sourcePostures = run.sourcePostures.flatMap((value) => {
    const parsed = sourcePostureSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  const modalityPolarities = run.modalityPolarities.flatMap((value) => {
    const parsed = modalityPolaritySchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  const generation: SafeRetrievalOperation = {
    model: (message.model ?? run.model).slice(0, 160),
    durationMs: message.durationMs ?? 0,
    retryCount: message.retryCount,
    usage: compactAiUsage(message.usage ?? {}),
    ...(message.requestId ? { requestId: message.requestId.slice(0, 160) } : {}),
  };
  return {
    answer: message.answer,
    citations: citations.map(serializeCitation),
    insufficient: citations.length === 0,
    trace: [
      {
        mode: "exact",
        title: "Authorized source boundary",
        detail: `${sources.length} exact active Dropbox revisions; no inferred files added`,
      },
      {
        mode: "regex",
        title: "Regex ontology",
        detail: `${contributors.regex} bounded ontology passages contributed`,
      },
      {
        mode: "semantic",
        title: "OpenAI file_search",
        detail: `${contributors.semantic} hosted passages retained after the exact document filter`,
      },
    ],
    inspection: passages.map((passage) =>
      toPassageInspection(passage, contextualAnnotations[passage.id]),
    ),
    retrieval: {
      scope: run.regexScopes[0] ?? "recommended_high_specificity_alternation",
      categories: run.regexCategories,
      sourcePostures,
      modalityPolarities,
      queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
      runId: run.id,
      cached: true,
      operation: operationFromMetrics(run.model, run.metrics),
      ...(phase7
        ? {
            phase7: {
              protocol: phase7.protocol,
              bindingSha256: phase7.bindingSha256,
              readingPlanSha256: phase7.readingPlanSha256,
              evidencePacketSha256: phase7.evidencePacketSha256,
              evidenceContentFingerprint: phase7.evidenceContentFingerprint,
            },
          }
        : {}),
    },
    generation,
  };
}

export async function loadLatestProductionChatFailure(
  db: Database,
  session: LiveSession,
): Promise<SafeGroundedChatFailure | null> {
  const [run] = await db
    .select({ id: retrievalRuns.id })
    .from(retrievalRuns)
    .where(
      and(
        eq(retrievalRuns.tenantId, session.tenantId),
        eq(retrievalRuns.requestedByUserId, session.userId),
        eq(retrievalRuns.errorCode, "chat_citation_validation_failed"),
      ),
    )
    .orderBy(desc(retrievalRuns.createdAt))
    .limit(1);
  if (!run) return null;
  const [privateRecord] = await db
    .select({ requestId: chatMessages.openaiRequestId })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.tenantId, session.tenantId),
        eq(chatMessages.retrievalRunId, run.id),
        eq(chatMessages.role, "system"),
      ),
    )
    .limit(1);
  return {
    error: "The provider answer failed the application citation and grounding audit.",
    code: "chat_citation_validation_failed",
    stage: "answer_validation",
    retryable: false,
    runId: run.id,
    ...(privateRecord?.requestId ? { requestId: privateRecord.requestId } : {}),
  };
}

function answerFailure(error: unknown, runId: string): ProductionChatError {
  if (error instanceof OpenAIGroundedAnswerValidationError) {
    const requestId = error.operation.requestId ?? error.operation.responseId;
    return new ProductionChatError(
      {
        error: "The provider answer failed the application citation and grounding audit.",
        code: "chat_citation_validation_failed",
        stage: "answer_validation",
        retryable: false,
        runId,
        ...(requestId ? { requestId } : {}),
      },
      { cause: error },
    );
  }
  if (error instanceof OpenAIResponseStatusError) {
    const requestId = error.operation.requestId ?? error.operation.responseId;
    const maxOutput = error.code === "provider_incomplete_max_output_tokens";
    const filtered = error.code === "provider_incomplete_content_filter";
    return new ProductionChatError(
      {
        error: maxOutput
          ? "Grounded answer generation reached its output-token ceiling before a complete structured answer was available."
          : filtered
            ? "Grounded answer generation was stopped by the provider content filter."
            : "The provider did not return a complete grounded structured answer.",
        code: error.code,
        stage: "answer_generation",
        retryable: maxOutput,
        runId,
        ...(requestId ? { requestId } : {}),
      },
      { cause: error },
    );
  }
  if (error instanceof GroundingValidationError || error instanceof z.ZodError) {
    return new ProductionChatError(
      {
        error: "The provider answer failed the application citation and grounding audit.",
        code: "grounded_answer_validation_failed",
        stage: "answer_validation",
        retryable: false,
        runId,
      },
      { cause: error },
    );
  }
  return new ProductionChatError(
    {
      error: "Grounded answer generation failed after retrieval completed.",
      code: "grounded_answer_generation_failed",
      stage: "answer_generation",
      retryable: false,
      runId,
    },
    { cause: error },
  );
}

export function toPassageInspection(
  passage: RetrievedPassage,
  contextualStatus?: ContextualStatusAnnotation,
): PassageInspection {
  return {
    id: passage.id,
    fusedRank: passage.fusedRank,
    passageHash: passage.excerptHash,
    source: {
      documentId: passage.document.documentId,
      dropboxFileId: passage.document.dropboxFileId,
      dropboxRevision: passage.document.dropboxRevision,
      displayPath: passage.document.displayPath,
      sourceChecksum: passage.document.sourceChecksum,
      normalizedChecksum: passage.document.normalizedChecksum,
    },
    locator: passage.locator,
    context: passage.excerpt,
    signals: passage.signals,
    regexMatches: passage.regexContributions,
    transitionMatches: passage.transitionContributions,
    relationMatches: passage.relationContributions,
    ...(contextualStatus ? { contextualStatus } : {}),
  };
}

export function toSafeRetrievalOperation(operation: OperationMetadata): SafeRetrievalOperation {
  const requestId = operation.requestId ?? operation.responseId;
  return {
    model: operation.model.slice(0, 160),
    durationMs: operation.durationMs,
    retryCount: operation.retryCount,
    usage: compactAiUsage(operation.usage),
    ...(requestId ? { requestId: requestId.slice(0, 160) } : {}),
  };
}

function operationFromMetrics(model: string, metrics: RunMetrics): SafeRetrievalOperation {
  return {
    model: model.slice(0, 160),
    durationMs: metrics.providerDurationMs ?? metrics.durationMs ?? 0,
    retryCount: metrics.retries ?? 0,
    usage: {
      ...(metrics.inputTokens === undefined ? {} : { inputTokens: metrics.inputTokens }),
      ...(metrics.outputTokens === undefined ? {} : { outputTokens: metrics.outputTokens }),
      ...(metrics.totalTokens === undefined ? {} : { totalTokens: metrics.totalTokens }),
    },
    ...(metrics.openaiRequestId ? { requestId: metrics.openaiRequestId.slice(0, 160) } : {}),
  };
}

async function loadPhase7Setup(input: {
  db: Database;
  tenantId: string;
  sources: readonly SourceRow[];
  query: string;
  artifactKind?: ArtifactKind;
  coverageMode: CoverageMode;
  regexScope: string;
  categories: readonly string[];
  sourcePostures: readonly SourcePosture[];
  modalityPolarities: readonly ModalityPolarity[];
  model: string;
}): Promise<
  | {
      protocol: ReturnType<typeof loadCorpus17ReadingProtocol>;
      binding: Corpus17Binding;
      bindingSha256: string;
      readingPlan: ReturnType<typeof buildReadingPlan>;
    }
  | undefined
> {
  const rootIds = [...new Set(input.sources.map((source) => source.corpusRootId))].sort();
  const roots = await input.db
    .select({
      id: corpusRoots.id,
      boundaryProfile: corpusRoots.boundaryProfile,
      status: corpusRoots.status,
      connectionStatus: dropboxConnections.status,
    })
    .from(corpusRoots)
    .innerJoin(
      dropboxConnections,
      and(
        eq(dropboxConnections.tenantId, corpusRoots.tenantId),
        eq(dropboxConnections.id, corpusRoots.connectionId),
      ),
    )
    .where(
      and(
        eq(corpusRoots.tenantId, input.tenantId),
        inArray(corpusRoots.id, rootIds),
        isNull(corpusRoots.deletedAt),
      ),
    );
  const auditedRoots = roots.filter(
    (root) => root.boundaryProfile === AUDITED_CORPUS_BOUNDARY_PROFILE,
  );
  if (auditedRoots.length === 0) return undefined;
  if (auditedRoots.length !== 1 || roots.length !== 1 || rootIds.length !== 1) {
    throw new Error("Corpus-18 protocol runs cannot mix audited and legacy corpus roots.");
  }
  if (auditedRoots[0]!.status !== "active" || auditedRoots[0]!.connectionStatus !== "active") {
    throw new Error("The audited Corpus-18 root or Dropbox connection is not active.");
  }
  const [profile] = await input.db
    .select()
    .from(workspaceRuntimeProfiles)
    .where(eq(workspaceRuntimeProfiles.tenantId, input.tenantId))
    .limit(1);
  if (!profile?.readingProtocolEnabled) {
    throw new Error("The Phase-7 reading protocol is disabled for this workspace.");
  }
  if (input.artifactKind && !profile.corpusArtifactEnabled) {
    throw new Error("Corpus Artifact generation is disabled for this workspace.");
  }
  const protocol = loadCorpus17ReadingProtocol();
  if (
    profile.readingProtocolId !== protocol.protocol.protocol_id ||
    profile.readingProtocolVersion !== protocol.protocol.version ||
    profile.readingProtocolSha256 !== protocol.checksum
  ) {
    throw new Error("The workspace reading-protocol selector does not match the loaded protocol.");
  }
  const active = await loadActiveCorpus17Binding(input.db, input.tenantId, auditedRoots[0]!.id);
  if (!active) throw new Error("The audited Corpus-18 evidence binding is not active.");
  if (
    active.ontologyRuntimeSha256 !== RUNTIME_ONTOLOGY.runtimeChecksum ||
    active.readingProtocolSha256 !== protocol.checksum
  ) {
    throw new Error("The Corpus-18 binding was built for a different runtime or protocol.");
  }
  const binding = corpus17BindingSchema.parse({
    schemaVersion: active.schemaVersion,
    corpusRootId: active.corpusRootId,
    entries: active.entries,
  });
  const selectedDocumentIds = new Set(input.sources.map((source) => source.documentId));
  const selectedEntries = binding.entries.filter((entry) =>
    selectedDocumentIds.has(entry.document.documentId),
  );
  if (selectedEntries.length !== input.sources.length) {
    throw new Error("A selected source is outside the active C01-C18 binding.");
  }
  const selectedEntryByDocument = new Map(
    selectedEntries.map((entry) => [entry.document.documentId, entry]),
  );
  for (const source of input.sources) {
    const entry = selectedEntryByDocument.get(source.documentId);
    if (
      !entry ||
      entry.documentVersionId !== source.documentVersionId ||
      entry.normalizedDocumentId !== source.normalizedDocumentId ||
      entry.document.tenantId !== source.tenantId ||
      entry.document.corpusRootId !== source.corpusRootId ||
      entry.document.dropboxFileId !== source.dropboxFileId ||
      entry.document.dropboxRevision !== source.dropboxRevision ||
      entry.document.sourceChecksum !== source.sourceChecksum ||
      entry.document.normalizedChecksum !== source.normalizedChecksum
    ) {
      throw new Error("A selected source no longer matches its immutable Corpus-18 binding row.");
    }
  }
  const maximumHops =
    input.artifactKind === "mental_map" || input.artifactKind === "conceptual_framework_map"
      ? protocol.protocol.default_limits.diagram_graph_discovery_hops
      : protocol.protocol.default_limits.graph_discovery_hops;
  const readingPlan = buildReadingPlan({
    schemaVersion: "agng-reading-plan-v1",
    tenantId: input.tenantId,
    corpusRootId: active.corpusRootId,
    orderedDocumentVersionIds: selectedEntries.map((entry) => entry.documentVersionId),
    bindingSha256: active.bindingSha256,
    ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
    protocol: {
      id: protocol.protocol.protocol_id,
      version: protocol.protocol.version,
      promptVersion: protocol.protocol.prompt_version,
      sha256: protocol.checksum,
    },
    applicationVersion: "0.1.0",
    request: input.query.normalize("NFC").trim(),
    artifactKind: input.artifactKind ?? null,
    coverageMode: input.coverageMode,
    regexScope: input.regexScope,
    regexCategories: [...input.categories],
    sourcePostureFilters: [...input.sourcePostures],
    modalityFilters: [...input.modalityPolarities],
    queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
    retrieval: { tuning: DEFAULT_TUNING, modes: ["exact", "regex", "semantic"], maxPerDocument: 5 },
    graph: {
      maximumHops,
      maximumRecords: protocol.protocol.default_limits.maximum_graph_records,
      tieBreak: "stable_record_id",
    },
    evidence: {
      maximumPassages: protocol.protocol.default_limits.maximum_passages,
      maximumCharacters: protocol.protocol.default_limits.maximum_evidence_characters,
      diversity: "audited_source_identity_then_fused_rank",
    },
    model: { id: input.model, fileSearch: true, structuredOutput: true },
  });
  return { protocol, binding, bindingSha256: active.bindingSha256, readingPlan };
}

function uniqueRelations(
  passages: readonly RetrievedPassage[],
  maximum: number,
): RelationContribution[] {
  const byId = new Map<string, RelationContribution>();
  for (const relation of passages.flatMap((passage) => passage.relationContributions)) {
    if (!byId.has(relation.relationId)) byId.set(relation.relationId, relation);
  }
  return [...byId.values()]
    .sort((left, right) => left.relationId.localeCompare(right.relationId, "en-US"))
    .slice(0, maximum);
}

function phase7FromStoredConfiguration(
  configuration: Record<string, unknown>,
): ProductionRetrievalPhase7 | undefined {
  const phase7 = configuration.phase7;
  if (!phase7 || typeof phase7 !== "object") return undefined;
  const record = phase7 as Record<string, unknown>;
  const protocol = record.protocol;
  const plan = record.readingPlan;
  const packet = evidencePacketSchema.safeParse(record.evidencePacket);
  if (
    !protocol ||
    typeof protocol !== "object" ||
    !plan ||
    typeof plan !== "object" ||
    !packet.success
  ) {
    return undefined;
  }
  const protocolRecord = protocol as Record<string, unknown>;
  const requiredStrings = [
    protocolRecord.id,
    protocolRecord.version,
    protocolRecord.promptVersion,
    protocolRecord.sha256,
    record.bindingSha256,
    record.readingPlanSha256,
    record.evidencePacketSha256,
    record.evidenceContentFingerprint,
  ];
  if (!requiredStrings.every((value) => typeof value === "string" && value.length > 0)) {
    return undefined;
  }
  return {
    protocol: {
      id: protocolRecord.id as string,
      version: protocolRecord.version as string,
      promptVersion: protocolRecord.promptVersion as string,
      sha256: protocolRecord.sha256 as string,
    },
    bindingSha256: record.bindingSha256 as string,
    readingPlanSha256: record.readingPlanSha256 as string,
    evidencePacketSha256: record.evidencePacketSha256 as string,
    evidenceContentFingerprint: record.evidenceContentFingerprint as string,
    readingPlan: plan as Record<string, unknown>,
    evidencePacket: packet.data,
  };
}

async function loadAuthorizedSources(
  db: Database,
  tenantId: string,
  documentIds: readonly string[],
): Promise<SourceRow[]> {
  const rows = await db
    .select({
      tenantId: documents.tenantId,
      corpusRootId: documents.corpusRootId,
      documentId: documents.id,
      documentVersionId: documentVersions.id,
      normalizedDocumentId: normalizedDocuments.id,
      dropboxFileId: documents.dropboxFileId,
      dropboxRevision: documentVersions.dropboxRevision,
      displayPath: documents.displayPath,
      extension: documents.extension,
      sourceChecksum: normalizedDocuments.sourceSha256,
      normalizedChecksum: normalizedDocuments.normalizedSha256,
      ingestionVersion: normalizedDocuments.ingestionVersion,
      storageLocator: normalizedDocuments.storageLocator,
      locatorMap: normalizedDocuments.locatorMap,
      openaiFileId: openaiFileMappings.openaiFileId,
      vectorStoreId: openaiFileMappings.vectorStoreId,
      openaiVectorStoreId: openaiVectorStores.openaiVectorStoreId,
    })
    .from(documents)
    .innerJoin(
      activeDocumentVersions,
      and(
        eq(activeDocumentVersions.tenantId, documents.tenantId),
        eq(activeDocumentVersions.documentId, documents.id),
      ),
    )
    .innerJoin(
      documentVersions,
      and(
        eq(documentVersions.tenantId, activeDocumentVersions.tenantId),
        eq(documentVersions.id, activeDocumentVersions.documentVersionId),
      ),
    )
    .innerJoin(
      openaiFileMappings,
      and(
        eq(openaiFileMappings.tenantId, documentVersions.tenantId),
        eq(openaiFileMappings.corpusRootId, documents.corpusRootId),
        eq(openaiFileMappings.documentId, documents.id),
        eq(openaiFileMappings.documentVersionId, documentVersions.id),
        eq(openaiFileMappings.ingestionVersion, CURRENT_INGESTION_VERSION),
        eq(openaiFileMappings.status, "ready"),
        isNull(openaiFileMappings.retiredAt),
        isNull(openaiFileMappings.deletedAt),
      ),
    )
    .innerJoin(
      normalizedDocuments,
      and(
        eq(normalizedDocuments.tenantId, openaiFileMappings.tenantId),
        eq(normalizedDocuments.id, openaiFileMappings.normalizedDocumentId),
        eq(normalizedDocuments.ingestionVersion, CURRENT_INGESTION_VERSION),
      ),
    )
    .innerJoin(
      openaiVectorStores,
      and(
        eq(openaiVectorStores.tenantId, openaiFileMappings.tenantId),
        eq(openaiVectorStores.id, openaiFileMappings.vectorStoreId),
        eq(openaiVectorStores.corpusRootId, documents.corpusRootId),
        eq(openaiVectorStores.status, "ready"),
        isNull(openaiVectorStores.deletedAt),
      ),
    )
    .where(
      and(
        eq(documents.tenantId, tenantId),
        inArray(documents.id, documentIds),
        eq(documents.status, "searchable"),
        eq(documentVersions.ingestionStatus, "searchable"),
        isNull(documents.tombstonedAt),
      ),
    )
    .orderBy(asc(documents.id));
  const byDocument = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (!byDocument.has(row.documentId)) byDocument.set(row.documentId, row);
  }
  const selected = [...byDocument.values()].sort((left, right) =>
    left.documentId.localeCompare(right.documentId),
  );
  const countsBySourceHash = new Map<string, number>();
  for (const source of selected) {
    countsBySourceHash.set(
      source.sourceChecksum,
      (countsBySourceHash.get(source.sourceChecksum) ?? 0) + 1,
    );
  }
  return selected.map((source) => {
    const groupSize = countsBySourceHash.get(source.sourceChecksum) ?? 1;
    return {
      ...source,
      ...(groupSize > 1 ? { contentEquivalenceGroupKey: `sha256:${source.sourceChecksum}` } : {}),
      independentEvidenceWeight: 1 / groupSize,
    };
  });
}

async function loadRegexCandidates(
  db: Database,
  tenantId: string,
  sources: readonly SourceRow[],
  scope: string,
  categories: readonly string[],
  activatedRelations: readonly RelationContribution[],
): Promise<PassageInput[]> {
  const conditions = [
    eq(regexTermHits.tenantId, tenantId),
    inArray(
      regexTermHits.documentVersionId,
      sources.map((source) => source.documentVersionId),
    ),
  ];
  if (categories.length > 0) {
    conditions.push(
      inArray(
        regexTermHits.scope,
        categories.map((category) => `category:${category}`),
      ),
      inArray(regexCategories.key, categories),
    );
  } else {
    conditions.push(eq(regexTermHits.scope, scope));
  }
  const hits = await db
    .select({
      id: regexTermHits.id,
      documentId: regexTermHits.documentId,
      context: regexTermHits.boundedContext,
      locator: regexTermHits.locator,
      rankingBoost: regexTermHits.rankingBoost,
      canonicalTerm: regexTerms.canonicalTerm,
      surfaceForm: regexTermHits.matchedSurfaceForm,
      category: regexCategories.key,
      relationship: regexTermHits.relationship,
      ambiguous: regexTerms.highAmbiguity,
      anchored: regexTermHits.anchored,
      scope: regexTermHits.scope,
      characterStart: regexTermHits.characterStart,
      characterEnd: regexTermHits.characterEnd,
      contextCharacterStart: regexTermHits.contextCharacterStart,
      contextCharacterEnd: regexTermHits.contextCharacterEnd,
      origin: regexTermHits.origin,
      overlayVersion: regexCalibrationOverlays.version,
      overlaySha256: regexCalibrationOverlays.overlaySha256,
      componentId: ontologyComponents.componentKey,
      componentVersion: ontologyComponents.version,
      componentSha256: ontologyComponents.artifactSha256,
      stableConceptId: regexTermHits.stableConceptId,
      matchRanking: regexTermHits.matchRanking,
    })
    .from(regexTermHits)
    .innerJoin(
      regexTerms,
      and(
        eq(regexTerms.regexDatabaseVersionId, regexTermHits.regexDatabaseVersionId),
        eq(regexTerms.id, regexTermHits.regexTermId),
      ),
    )
    .leftJoin(
      regexCategories,
      and(
        eq(regexCategories.regexDatabaseVersionId, regexTerms.regexDatabaseVersionId),
        eq(regexCategories.id, regexTerms.categoryId),
      ),
    )
    .leftJoin(
      regexCalibrationOverlays,
      eq(regexCalibrationOverlays.id, regexTermHits.calibrationOverlayId),
    )
    .leftJoin(ontologyComponents, eq(ontologyComponents.id, regexTermHits.ontologyComponentId))
    .where(and(...conditions))
    .orderBy(desc(regexTermHits.rankingBoost), asc(regexTermHits.characterStart))
    .limit(MAX_REGEX_CANDIDATES);
  const sourceByDocument = new Map(sources.map((source) => [source.documentId, source]));
  return hits.flatMap((hit, index): PassageInput[] => {
    const source = sourceByDocument.get(hit.documentId);
    const relationship =
      hit.relationship === "alias" || hit.relationship === "inflection"
        ? hit.relationship
        : "canonical";
    if (!source || !hit.context.trim()) return [];
    const rawContext = hit.context.slice(0, 4_000);
    const excerpt = stripTrustedNormalizedMarkers(rawContext);
    const projectedMatchedOffset =
      hit.contextCharacterStart === null
        ? undefined
        : hit.characterStart - hit.contextCharacterStart;
    const matchedOffset =
      projectedMatchedOffset !== undefined &&
      projectedMatchedOffset >= 0 &&
      rawContext.slice(projectedMatchedOffset, projectedMatchedOffset + hit.surfaceForm.length) ===
        hit.surfaceForm
        ? projectedMatchedOffset
        : rawContext.indexOf(hit.surfaceForm);
    if (matchedOffset < 0) return [];
    const normalizedCharacterStart =
      hit.contextCharacterStart ?? hit.characterStart - matchedOffset;
    if (normalizedCharacterStart < 0) return [];
    const contextualAnnotation = annotateContextualStatus({
      text: maskTrustedNormalizedMarkers(rawContext),
      focus: {
        startOffset: matchedOffset,
        endOffset: matchedOffset + hit.surfaceForm.length,
      },
      neighboringSentences: 1,
    });
    return [
      {
        id: randomUUID(),
        document: toDocumentIdentity(source),
        locator: hit.locator,
        excerpt,
        excerptHash: sha256(excerpt),
        normalizedCharacterStart,
        normalizedCharacterEnd: normalizedCharacterStart + rawContext.length,
        rank: index + 1,
        score: Math.max(0, Math.min(1, hit.rankingBoost)),
        explanation: `Ontology match for ${hit.canonicalTerm}`,
        independentEvidenceWeight: source.independentEvidenceWeight,
        regexContributions: [
          {
            canonicalTerm: hit.canonicalTerm,
            surfaceForm: hit.surfaceForm,
            category: hit.category ?? "uncategorized",
            scope: hit.scope,
            relationship,
            ambiguous: hit.ambiguous,
            anchored: hit.anchored,
            origin: normalizeRegexOrigin(hit.origin),
            ...(hit.overlayVersion ? { overlayVersion: hit.overlayVersion } : {}),
            ...(hit.overlaySha256 ? { overlaySha256: hit.overlaySha256 } : {}),
            ...(hit.componentId ? { componentId: hit.componentId } : {}),
            ...(hit.componentVersion ? { componentVersion: hit.componentVersion } : {}),
            ...(hit.componentSha256 ? { componentSha256: hit.componentSha256 } : {}),
            ...(hit.stableConceptId ? { stableConceptId: hit.stableConceptId } : {}),
            ...(isMatchRanking(hit.matchRanking) ? { matchRanking: hit.matchRanking } : {}),
          },
        ],
        transitionContributions: detectTransitionContributions(excerpt),
        relationContributions: passageRelationContributions(excerpt, activatedRelations),
        contextualAnnotation,
      },
    ];
  });
}

async function loadPersistedPassages(
  db: Database,
  tenantId: string,
  runId: string,
  sources: readonly SourceRow[],
): Promise<RetrievedPassage[]> {
  const rows = await db
    .select()
    .from(retrievedPassages)
    .where(
      and(eq(retrievedPassages.tenantId, tenantId), eq(retrievedPassages.retrievalRunId, runId)),
    )
    .orderBy(asc(retrievedPassages.fusedRank));
  const sourceByDocument = new Map(sources.map((source) => [source.documentId, source]));
  return rows.flatMap((row): RetrievedPassage[] => {
    const source = sourceByDocument.get(row.documentId);
    if (!source) return [];
    return [
      {
        id: row.id,
        document: toDocumentIdentity(source),
        locator: row.locator,
        excerpt: row.excerpt,
        excerptHash: row.excerptSha256,
        ...(row.openaiFileId ? { openaiFileId: row.openaiFileId } : {}),
        ...(row.openaiVectorStoreId ? { vectorStoreId: row.openaiVectorStoreId } : {}),
        signals: row.signals,
        regexContributions: row.regexContributions,
        transitionContributions: row.transitionContributions,
        relationContributions: row.relationContributions.map((relation) => ({
          ...relation,
          relationKind: relation.relationKind ?? "typed_relation",
        })),
        fusedRank: row.fusedRank,
      },
    ];
  });
}

async function loadPersistedAnnotations(
  db: Database,
  tenantId: string,
  runId: string,
): Promise<Record<string, ContextualStatusAnnotation>> {
  const rows = await db
    .select({
      passageId: passageContextAnnotations.retrievedPassageId,
      payload: passageContextAnnotations.annotationPayload,
    })
    .from(passageContextAnnotations)
    .where(
      and(
        eq(passageContextAnnotations.tenantId, tenantId),
        eq(passageContextAnnotations.retrievalRunId, runId),
      ),
    );
  return Object.fromEntries(
    rows.flatMap((row) => {
      const annotation = contextualStatusAnnotationSchema.safeParse(
        normalizeHistoricalAnnotationForDisplay(row.payload),
      );
      return annotation.success ? [[row.passageId, annotation.data] as const] : [];
    }),
  );
}

function normalizeHistoricalAnnotationForDisplay(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  if (record.annotationVersion !== "field-modulation-context.v1") return payload;
  const historicalPostures: unknown[] | undefined = Array.isArray(record.sourcePostures)
    ? (record.sourcePostures as unknown[])
    : undefined;
  const sourcePostures = historicalPostures
    ? historicalPostures.map((posture): unknown =>
        posture === "cultural_or_linguistic_usage" ? "cultural_or_linguistic" : posture,
      )
    : record.sourcePostures;
  const modalityPolarity =
    record.modalityPolarity === "conditional/subjunctive"
      ? "conditional_or_subjunctive"
      : record.modalityPolarity === "quoted/attributed"
        ? "quoted_or_attributed"
        : record.modalityPolarity;
  return {
    ...record,
    sourcePostures,
    modalityPolarity,
    annotationVersion: "corpus17-context.v2",
    derivedFromAnnotationVersion: "field-modulation-context.v1",
  };
}

async function persistContextualAnnotations(input: {
  db: Database;
  tenantId: string;
  runId: string;
  passages: readonly RetrievedPassage[];
  sources: ReadonlyMap<string, SourceRow>;
  annotations: Readonly<Record<string, ContextualStatusAnnotation>>;
}): Promise<void> {
  const values = input.passages.flatMap((passage) => {
    const annotation = input.annotations[passage.id];
    const source = input.sources.get(passage.document.documentId);
    const passageStart = passage.normalizedCharacterStart;
    if (!annotation || !source || passageStart === undefined) return [];
    const evidence = annotation.supportingEvidence[0] ?? annotation.focusSpan;
    const absolute = (offset: number): number => passageStart + offset;
    return [
      {
        tenantId: input.tenantId,
        retrievalRunId: input.runId,
        retrievedPassageId: passage.id,
        documentId: source.documentId,
        documentVersionId: source.documentVersionId,
        normalizedDocumentId: source.normalizedDocumentId,
        normalizedSha256: source.normalizedChecksum,
        contextStart: absolute(annotation.contextWindow.startOffset),
        contextEnd: absolute(annotation.contextWindow.endOffset),
        evidenceStart: absolute(evidence.startOffset),
        evidenceEnd: absolute(evidence.endOffset),
        locator: passage.locator,
        sourcePostures: annotation.sourcePostures,
        polarity: annotation.modalityPolarity,
        referentialUses: annotation.referentialContexts,
        evidenceSpan: evidence.text,
        evidenceSpanSha256: evidence.sha256,
        supportingEvidence: annotation.supportingEvidence.map((item) => ({
          startOffset: absolute(item.startOffset),
          endOffset: absolute(item.endOffset),
          text: item.text,
          sha256: item.sha256,
          reasonCode: item.reasonCode,
        })),
        annotationMethod: annotation.annotationMethod,
        annotationVersion: annotation.annotationVersion,
        reasonCodes: annotation.reasonCodes,
        reviewState: annotation.reviewState,
        annotationPayload: annotation,
      },
    ];
  });
  if (values.length > 0) await input.db.insert(passageContextAnnotations).values(values);
}

function toDocumentIdentity(source: SourceRow) {
  return {
    tenantId: source.tenantId,
    corpusRootId: source.corpusRootId,
    documentId: source.documentId,
    dropboxFileId: source.dropboxFileId,
    dropboxRevision: source.dropboxRevision,
    displayPath: source.displayPath,
    sourceChecksum: source.sourceChecksum,
    normalizedChecksum: source.normalizedChecksum,
    extension: source.extension,
  };
}

async function groundSemanticResults(
  results: readonly InspectableFileSearchResult[],
  sources: readonly SourceRow[],
  activatedRelations: readonly RelationContribution[],
): Promise<PassageInput[]> {
  const sourceByDocument = new Map(sources.map((source) => [source.documentId, source] as const));
  const normalizedBodies = new Map<string, Promise<string>>();
  const grounded = await Promise.all(
    results.map(async (result, index): Promise<PassageInput | undefined> => {
      const source = sourceByDocument.get(result.documentId);
      if (!source || source.openaiFileId !== result.openaiFileId) return undefined;
      let body = normalizedBodies.get(source.documentId);
      if (!body) {
        body = readNormalizedDocument({
          tenantId: source.tenantId,
          documentVersionId: source.documentVersionId,
          storageLocator: source.storageLocator,
          expectedChecksum: source.normalizedChecksum,
        });
        normalizedBodies.set(source.documentId, body);
      }
      const local = groundHostedPassage(result.text, await body, source.locatorMap);
      if (!local) return undefined;
      return {
        id: randomUUID(),
        document: toDocumentIdentity(source),
        locator: local.locator,
        excerpt: local.excerpt,
        excerptHash: sha256(local.excerpt),
        normalizedCharacterStart: local.characterStart,
        normalizedCharacterEnd: local.characterEnd,
        openaiFileId: result.openaiFileId,
        vectorStoreId: source.openaiVectorStoreId,
        rank: index + 1,
        score: result.score,
        explanation:
          "OpenAI file_search result mapped to one checksum-verified local normalized chunk",
        independentEvidenceWeight: source.independentEvidenceWeight,
        transitionContributions: detectTransitionContributions(local.excerpt),
        relationContributions: passageRelationContributions(local.excerpt, activatedRelations),
        contextualAnnotation: annotateContextualStatus({
          text: local.annotationText,
          neighboringSentences: 1,
        }),
      };
    }),
  );
  return grounded.filter((candidate): candidate is PassageInput => candidate !== undefined);
}

function contributorCounts(passages: readonly RetrievedPassage[]) {
  return {
    exact: passages.filter((passage) => passage.signals.some((signal) => signal.mode === "exact"))
      .length,
    regex: passages.filter((passage) => passage.signals.some((signal) => signal.mode === "regex"))
      .length,
    semantic: passages.filter((passage) =>
      passage.signals.some((signal) => signal.mode === "semantic"),
    ).length,
  };
}

function normalizeRegexOrigin(
  value: string,
): "corpus_database" | "calibration_addendum" | "seed_terminology" | "critical_correction" {
  if (
    value === "calibration_addendum" ||
    value === "seed_terminology" ||
    value === "critical_correction"
  ) {
    return value;
  }
  return "corpus_database";
}

function isMatchRanking(
  value: string | null,
): value is "low" | "low_without_anchor" | "normal" | "source_local" {
  return (
    value === "low" ||
    value === "low_without_anchor" ||
    value === "normal" ||
    value === "source_local"
  );
}

function stripTrustedNormalizedMarkers(value: string): string {
  return value
    .replace(TRUSTED_NORMALIZED_MARKER, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function maskTrustedNormalizedMarkers(value: string): string {
  return value.replace(TRUSTED_NORMALIZED_MARKER, (marker) => " ".repeat(marker.length));
}

export function safeRetrievalErrorMessage(error: unknown): string {
  if (error instanceof Error && error.name === "AbortError") {
    return "The retrieval request was cancelled.";
  }
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  if (status === 429) return "OpenAI rate-limited retrieval; retry after the provider window.";
  if (status === 401 || status === 403) {
    return "OpenAI retrieval authorization failed; verify the server-side project configuration.";
  }
  return "Retrieval failed before revision-backed evidence could be committed.";
}

function compactSignal(signal: {
  mode: "exact" | "regex" | "semantic";
  rank: number;
  score?: number | undefined;
  explanation: string;
}): RetrievalSignalRecord {
  return {
    mode: signal.mode,
    rank: signal.rank,
    explanation: signal.explanation,
    ...(signal.score === undefined ? {} : { score: signal.score }),
  };
}

function compactAiUsage(usage: {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
}): UsageMetadata {
  return {
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
  };
}
