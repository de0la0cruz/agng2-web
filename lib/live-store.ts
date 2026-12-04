import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import {
  activeDocumentVersions,
  chatMessages,
  cleanupRuns,
  corpus17BindingSets,
  corpus17SourceBindings,
  corpusRoots,
  documentVersions,
  documents,
  dropboxConnections,
  normalizedDocuments,
  openaiFileMappings,
  openaiVectorStores,
  outputArtifacts,
  outputRoots,
  privacyConsents,
  regexTermHits,
  retrievalRunSources,
  retrievalRuns,
  retrievedPassages,
  synthesisCitations,
  synthesisRuns,
  synthesisSources,
  syncRuns,
  workspaceRuntimeProfiles,
  type Database,
} from "@agng/db";
import { AUDITED_CORPUS_BOUNDARY_PROFILE, AUDITED_CORPUS_SOURCE_COUNT } from "@agng/regex-ontology";

import type { MockDocument, MockRun, MockStoreSnapshot, MockSynthesis } from "./mock-store";

export interface LiveSession {
  tenantId: string;
  userId: string;
}

/**
 * Build the browser's tenant-scoped read model from durable records. The
 * authorized source selection is deliberately request-scoped; it is supplied
 * authorization decision by itself.
 */
export async function loadLiveSnapshot(
  db: Database,
  session: LiveSession,
  selectedDocumentIds: readonly string[] = [],
): Promise<MockStoreSnapshot> {
  const tenant = eq(dropboxConnections.tenantId, session.tenantId);
  const [
    connections,
    roots,
    auditedRootRows,
    outputs,
    consents,
    documentRows,
    syncRows,
    cleanupRows,
    retrievalRows,
    chatRows,
    synthesisRows,
    artifactRows,
    runtimeProfileRows,
    bindingRows,
    bindingSourceRows,
  ] = await Promise.all([
    db
      .select({
        id: dropboxConnections.id,
        accountName: dropboxConnections.accountDisplayName,
        status: dropboxConnections.status,
      })
      .from(dropboxConnections)
      .where(tenant)
      .orderBy(desc(dropboxConnections.updatedAt))
      .limit(1),
    db
      .select({ path: corpusRoots.displayPath })
      .from(corpusRoots)
      .where(
        and(
          eq(corpusRoots.tenantId, session.tenantId),
          eq(corpusRoots.status, "active"),
          isNull(corpusRoots.deletedAt),
        ),
      )
      .orderBy(corpusRoots.normalizedPath),
    db
      .select({
        id: corpusRoots.id,
        status: corpusRoots.status,
        includedDropboxFileIds: corpusRoots.includedDropboxFileIds,
      })
      .from(corpusRoots)
      .where(
        and(
          eq(corpusRoots.tenantId, session.tenantId),
          eq(corpusRoots.boundaryProfile, AUDITED_CORPUS_BOUNDARY_PROFILE),
          isNull(corpusRoots.deletedAt),
        ),
      )
      .orderBy(desc(corpusRoots.updatedAt))
      .limit(1),
    db
      .select({ path: outputRoots.displayPath })
      .from(outputRoots)
      .where(
        and(
          eq(outputRoots.tenantId, session.tenantId),
          eq(outputRoots.status, "active"),
          eq(outputRoots.isDefault, true),
          isNull(outputRoots.deletedAt),
        ),
      )
      .limit(1),
    db
      .select({ status: privacyConsents.status })
      .from(privacyConsents)
      .where(
        and(
          eq(privacyConsents.tenantId, session.tenantId),
          eq(privacyConsents.userId, session.userId),
          eq(privacyConsents.noticeVersion, "v1"),
        ),
      )
      .orderBy(desc(privacyConsents.createdAt))
      .limit(1),
    db
      .select({
        id: documents.id,
        corpusRootId: documents.corpusRootId,
        dropboxFileId: documents.dropboxFileId,
        revision: documentVersions.dropboxRevision,
        name: documents.filename,
        path: documents.displayPath,
        extension: documents.extension,
        bytes: documentVersions.byteSize,
        modifiedAt: documentVersions.serverModifiedAt,
        documentStatus: documents.status,
        ingestionStatus: documentVersions.ingestionStatus,
        checksum: documentVersions.sourceSha256,
      })
      .from(documents)
      .leftJoin(
        activeDocumentVersions,
        and(
          eq(activeDocumentVersions.tenantId, documents.tenantId),
          eq(activeDocumentVersions.documentId, documents.id),
        ),
      )
      .leftJoin(
        documentVersions,
        and(
          eq(documentVersions.tenantId, activeDocumentVersions.tenantId),
          eq(documentVersions.id, activeDocumentVersions.documentVersionId),
        ),
      )
      .where(and(eq(documents.tenantId, session.tenantId), isNull(documents.tombstonedAt)))
      .orderBy(documents.normalizedPath),
    db
      .select({
        id: syncRuns.id,
        corpusRootId: syncRuns.corpusRootId,
        status: syncRuns.status,
        startedAt: syncRuns.startedAt,
        requestedAt: syncRuns.requestedAt,
        completedAt: syncRuns.finishedAt,
        metrics: syncRuns.metrics,
        errorMessage: syncRuns.errorMessage,
      })
      .from(syncRuns)
      .where(eq(syncRuns.tenantId, session.tenantId))
      .orderBy(desc(syncRuns.requestedAt))
      .limit(30),
    db
      .select({
        id: cleanupRuns.id,
        status: cleanupRuns.status,
        requestedAt: cleanupRuns.requestedAt,
        startedAt: cleanupRuns.startedAt,
        completedAt: cleanupRuns.finishedAt,
        metrics: cleanupRuns.metrics,
        errorMessage: cleanupRuns.errorMessage,
      })
      .from(cleanupRuns)
      .where(eq(cleanupRuns.tenantId, session.tenantId))
      .orderBy(desc(cleanupRuns.requestedAt))
      .limit(30),
    db
      .select({
        id: retrievalRuns.id,
        status: retrievalRuns.status,
        startedAt: retrievalRuns.createdAt,
        completedAt: retrievalRuns.completedAt,
        resultCount: retrievalRuns.resultCount,
        metrics: retrievalRuns.metrics,
        errorMessage: retrievalRuns.errorMessage,
      })
      .from(retrievalRuns)
      .where(eq(retrievalRuns.tenantId, session.tenantId))
      .orderBy(desc(retrievalRuns.createdAt))
      .limit(30),
    db
      .select({
        id: chatMessages.id,
        retrievalRunId: chatMessages.retrievalRunId,
        model: chatMessages.model,
        durationMs: chatMessages.durationMs,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.tenantId, session.tenantId),
          eq(chatMessages.role, "assistant"),
          isNotNull(chatMessages.retrievalRunId),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(30),
    db
      .select({
        id: synthesisRuns.id,
        corpusRootId: synthesisRuns.corpusRootId,
        status: synthesisRuns.status,
        recipe: synthesisRuns.recipe,
        startedAt: synthesisRuns.startedAt,
        createdAt: synthesisRuns.createdAt,
        completedAt: synthesisRuns.completedAt,
        metrics: synthesisRuns.metrics,
        errorMessage: synthesisRuns.errorMessage,
        finalMarkdown: synthesisRuns.finalMarkdown,
        draftMarkdown: synthesisRuns.draftMarkdown,
        sourceSetHash: synthesisRuns.sourceSetHash,
        regexDatabaseSha256: synthesisRuns.regexDatabaseSha256,
        calibrationOverlaySha256: synthesisRuns.calibrationOverlaySha256,
        calibrationOverlayVersion: synthesisRuns.calibrationOverlayVersion,
        contextAnnotationVersion: synthesisRuns.contextAnnotationVersion,
        contextAnnotationMethod: synthesisRuns.contextAnnotationMethod,
        sourcePostureFilters: synthesisRuns.sourcePostureFilters,
        polarityFilters: synthesisRuns.polarityFilters,
        queryExpansionProfile: synthesisRuns.queryExpansionProfile,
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
        approvedAt: synthesisRuns.approvedAt,
        approvedByUserId: synthesisRuns.approvedByUserId,
      })
      .from(synthesisRuns)
      .where(eq(synthesisRuns.tenantId, session.tenantId))
      .orderBy(desc(synthesisRuns.createdAt))
      .limit(30),
    db
      .select({
        id: outputArtifacts.id,
        synthesisRunId: outputArtifacts.synthesisRunId,
        outputPath: outputArtifacts.outputPath,
        outputRevision: outputArtifacts.outputDropboxRevision,
        manifestPath: outputArtifacts.manifestPath,
        manifestRevision: outputArtifacts.manifestDropboxRevision,
        bytes: outputArtifacts.byteSize,
        status: outputArtifacts.status,
        createdAt: outputArtifacts.createdAt,
        writtenAt: outputArtifacts.writtenAt,
        errorMessage: outputArtifacts.errorMessage,
      })
      .from(outputArtifacts)
      .where(and(eq(outputArtifacts.tenantId, session.tenantId), isNull(outputArtifacts.deletedAt)))
      .orderBy(desc(outputArtifacts.createdAt))
      .limit(30),
    db
      .select({
        enabled: workspaceRuntimeProfiles.readingProtocolEnabled,
        corpusArtifactEnabled: workspaceRuntimeProfiles.corpusArtifactEnabled,
        id: workspaceRuntimeProfiles.readingProtocolId,
        version: workspaceRuntimeProfiles.readingProtocolVersion,
        sha256: workspaceRuntimeProfiles.readingProtocolSha256,
      })
      .from(workspaceRuntimeProfiles)
      .where(eq(workspaceRuntimeProfiles.tenantId, session.tenantId))
      .limit(1),
    db
      .select({
        id: corpus17BindingSets.id,
        corpusRootId: corpus17BindingSets.corpusRootId,
        sha256: corpus17BindingSets.bindingSha256,
        ontologyRuntimeSha256: corpus17BindingSets.ontologyRuntimeSha256,
      })
      .from(corpus17BindingSets)
      .innerJoin(
        corpusRoots,
        and(
          eq(corpusRoots.tenantId, corpus17BindingSets.tenantId),
          eq(corpusRoots.id, corpus17BindingSets.corpusRootId),
          eq(corpusRoots.boundaryProfile, AUDITED_CORPUS_BOUNDARY_PROFILE),
          eq(corpusRoots.status, "active"),
          isNull(corpusRoots.deletedAt),
        ),
      )
      .where(
        and(
          eq(corpus17BindingSets.tenantId, session.tenantId),
          eq(corpus17BindingSets.active, true),
        ),
      )
      .orderBy(desc(corpus17BindingSets.createdAt)),
    db
      .select({
        corpusRootId: corpus17SourceBindings.corpusRootId,
        documentId: corpus17SourceBindings.documentId,
        corpusId: corpus17SourceBindings.corpusId,
      })
      .from(corpus17SourceBindings)
      .innerJoin(
        corpus17BindingSets,
        and(
          eq(corpus17BindingSets.tenantId, corpus17SourceBindings.tenantId),
          eq(corpus17BindingSets.id, corpus17SourceBindings.bindingSetId),
        ),
      )
      .innerJoin(
        corpusRoots,
        and(
          eq(corpusRoots.tenantId, corpus17SourceBindings.tenantId),
          eq(corpusRoots.id, corpus17SourceBindings.corpusRootId),
          eq(corpusRoots.boundaryProfile, AUDITED_CORPUS_BOUNDARY_PROFILE),
          eq(corpusRoots.status, "active"),
          isNull(corpusRoots.deletedAt),
        ),
      )
      .innerJoin(
        documents,
        and(
          eq(documents.tenantId, corpus17SourceBindings.tenantId),
          eq(documents.id, corpus17SourceBindings.documentId),
          eq(documents.corpusRootId, corpus17SourceBindings.corpusRootId),
          eq(documents.status, "searchable"),
          isNull(documents.tombstonedAt),
        ),
      )
      .innerJoin(
        activeDocumentVersions,
        and(
          eq(activeDocumentVersions.tenantId, corpus17SourceBindings.tenantId),
          eq(activeDocumentVersions.documentId, corpus17SourceBindings.documentId),
          eq(activeDocumentVersions.documentVersionId, corpus17SourceBindings.documentVersionId),
        ),
      )
      .innerJoin(
        documentVersions,
        and(
          eq(documentVersions.tenantId, corpus17SourceBindings.tenantId),
          eq(documentVersions.id, corpus17SourceBindings.documentVersionId),
          eq(documentVersions.ingestionStatus, "searchable"),
        ),
      )
      .innerJoin(
        normalizedDocuments,
        and(
          eq(normalizedDocuments.tenantId, corpus17SourceBindings.tenantId),
          eq(normalizedDocuments.id, corpus17SourceBindings.normalizedDocumentId),
          eq(normalizedDocuments.documentVersionId, corpus17SourceBindings.documentVersionId),
        ),
      )
      .innerJoin(
        openaiFileMappings,
        and(
          eq(openaiFileMappings.tenantId, corpus17SourceBindings.tenantId),
          eq(openaiFileMappings.corpusRootId, corpus17SourceBindings.corpusRootId),
          eq(openaiFileMappings.documentId, corpus17SourceBindings.documentId),
          eq(openaiFileMappings.documentVersionId, corpus17SourceBindings.documentVersionId),
          eq(openaiFileMappings.normalizedDocumentId, corpus17SourceBindings.normalizedDocumentId),
          eq(openaiFileMappings.status, "ready"),
          isNull(openaiFileMappings.retiredAt),
          isNull(openaiFileMappings.deletedAt),
        ),
      )
      .innerJoin(
        openaiVectorStores,
        and(
          eq(openaiVectorStores.tenantId, openaiFileMappings.tenantId),
          eq(openaiVectorStores.id, openaiFileMappings.vectorStoreId),
          eq(openaiVectorStores.corpusRootId, corpus17SourceBindings.corpusRootId),
          eq(openaiVectorStores.status, "ready"),
          isNull(openaiVectorStores.deletedAt),
        ),
      )
      .where(
        and(
          eq(corpus17SourceBindings.tenantId, session.tenantId),
          eq(corpus17BindingSets.active, true),
        ),
      ),
  ]);

  const documentIds = documentRows.map((document) => document.id);
  const hitRows =
    documentIds.length === 0
      ? []
      : await db
          .select({
            documentId: regexTermHits.documentId,
            count: sql<number>`count(*)::int`,
          })
          .from(regexTermHits)
          .where(
            and(
              eq(regexTermHits.tenantId, session.tenantId),
              inArray(regexTermHits.documentId, documentIds),
            ),
          )
          .groupBy(regexTermHits.documentId);
  const hitCount = new Map(hitRows.map((row) => [row.documentId, row.count]));
  const retrievalIds = retrievalRows.map((run) => run.id);
  const synthesisIds = synthesisRows.map((run) => run.id);
  const [retrievalSourceCountRows, synthesisSourceRows, synthesisCitationRows] = await Promise.all([
    retrievalIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            runId: retrievalRunSources.retrievalRunId,
            count: sql<number>`count(*)::int`,
          })
          .from(retrievalRunSources)
          .where(
            and(
              eq(retrievalRunSources.tenantId, session.tenantId),
              inArray(retrievalRunSources.retrievalRunId, retrievalIds),
            ),
          )
          .groupBy(retrievalRunSources.retrievalRunId),
    synthesisIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            runId: synthesisSources.synthesisRunId,
            documentId: synthesisSources.documentId,
          })
          .from(synthesisSources)
          .where(
            and(
              eq(synthesisSources.tenantId, session.tenantId),
              inArray(synthesisSources.synthesisRunId, synthesisIds),
            ),
          ),
    synthesisIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            runId: synthesisCitations.synthesisRunId,
            passageId: retrievedPassages.id,
            documentId: retrievedPassages.documentId,
            corpusRootId: documents.corpusRootId,
            dropboxFileId: retrievedPassages.dropboxFileId,
            dropboxRevision: retrievedPassages.dropboxRevision,
            displayPath: retrievedPassages.displayPath,
            sourceChecksum: retrievedPassages.sourceSha256,
            normalizedChecksum: retrievedPassages.normalizedSha256,
            extension: documents.extension,
            locator: retrievedPassages.locator,
            excerpt: retrievedPassages.excerpt,
            passageHash: retrievedPassages.excerptSha256,
          })
          .from(synthesisCitations)
          .innerJoin(
            retrievedPassages,
            and(
              eq(retrievedPassages.tenantId, synthesisCitations.tenantId),
              eq(retrievedPassages.id, synthesisCitations.retrievedPassageId),
            ),
          )
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, retrievedPassages.tenantId),
              eq(documents.id, retrievedPassages.documentId),
            ),
          )
          .where(
            and(
              eq(synthesisCitations.tenantId, session.tenantId),
              inArray(synthesisCitations.synthesisRunId, synthesisIds),
            ),
          ),
  ]);
  const retrievalSourceCounts = new Map(
    retrievalSourceCountRows.map((row) => [row.runId, row.count]),
  );
  const synthesisSourceIds = new Map<string, string[]>();
  for (const source of synthesisSourceRows) {
    const ids = synthesisSourceIds.get(source.runId) ?? [];
    ids.push(source.documentId);
    synthesisSourceIds.set(source.runId, ids);
  }
  const synthesisCitationsByRun = new Map<string, MockSynthesis["citations"]>();
  for (const row of synthesisCitationRows) {
    const citations = synthesisCitationsByRun.get(row.runId) ?? [];
    citations.push({
      id: `citation_${row.passageId}`,
      passageId: row.passageId,
      document: {
        tenantId: session.tenantId,
        corpusRootId: row.corpusRootId,
        documentId: row.documentId,
        dropboxFileId: row.dropboxFileId,
        dropboxRevision: row.dropboxRevision,
        displayPath: row.displayPath,
        sourceChecksum: row.sourceChecksum,
        normalizedChecksum: row.normalizedChecksum,
        extension: row.extension,
      },
      locator: row.locator,
      excerpt: row.excerpt,
      passageHash: row.passageHash,
    });
    synthesisCitationsByRun.set(row.runId, citations);
  }
  const selected = new Set(selectedDocumentIds);
  const auditedRoot = auditedRootRows[0];
  const eligibleBindingSourceRows = auditedRoot
    ? bindingSourceRows.filter((source) => source.corpusRootId === auditedRoot.id)
    : [];
  const connectionActive = connections[0]?.status === "active";
  const runtimeEnabled = runtimeProfileRows[0]?.enabled === true;
  const corpus17IdByDocument = new Map(
    eligibleBindingSourceRows.map((source) => [source.documentId, source.corpusId]),
  );
  const liveDocuments: MockDocument[] = documentRows.map((document) => {
    const corpus17Id = corpus17IdByDocument.get(document.id);
    return {
      id: document.id,
      dropboxFileId: document.dropboxFileId,
      revision: document.revision ?? "not-indexed",
      name: document.name,
      path: document.path,
      extension: document.extension,
      bytes: document.bytes ?? 0,
      modifiedAt: (document.modifiedAt ?? new Date(0)).toISOString(),
      status: toDocumentStatus(document.documentStatus, document.ingestionStatus),
      selected: selected.has(document.id),
      regexHits: hitCount.get(document.id) ?? 0,
      checksum: document.checksum ?? "",
      ...(corpus17Id ? { corpus17Id } : {}),
      ...(corpus17Id ? { serverAuthorized: runtimeEnabled && connectionActive } : {}),
    };
  });

  const auditedDocuments = auditedRoot
    ? liveDocuments.filter((document) =>
        documentRows.some((row) => row.id === document.id && row.corpusRootId === auditedRoot.id),
      )
    : [];
  const latestAuditedSync = auditedRoot
    ? syncRows.find((run) => run.corpusRootId === auditedRoot.id)
    : undefined;
  const binding = auditedRoot
    ? bindingRows.find((row) => row.corpusRootId === auditedRoot.id)
    : undefined;
  const authorizedCount = liveDocuments.filter((document) => document.serverAuthorized).length;
  const corpus17Readiness: MockStoreSnapshot["runtime"]["corpus17Readiness"] = {
    state: !runtimeEnabled
      ? "runtime_disabled"
      : !connectionActive
        ? "dropbox_disconnected"
        : !auditedRoot
          ? "boundary_not_activated"
          : auditedRoot.includedDropboxFileIds.length !== AUDITED_CORPUS_SOURCE_COUNT
            ? "boundary_incomplete"
            : auditedRoot.status !== "active"
              ? "root_paused"
              : latestAuditedSync?.status === "queued"
                ? "sync_queued"
                : latestAuditedSync?.status === "running"
                  ? "sync_running"
                  : latestAuditedSync?.status === "failed" && !binding
                    ? "sync_failed"
                    : auditedDocuments.filter((document) => document.status === "searchable")
                          .length < AUDITED_CORPUS_SOURCE_COUNT
                      ? "sync_required"
                      : !binding
                        ? "binding_pending"
                        : authorizedCount !== AUDITED_CORPUS_SOURCE_COUNT
                          ? "binding_stale"
                          : "ready",
    expectedCount: AUDITED_CORPUS_SOURCE_COUNT,
    activatedFileCount: auditedRoot?.includedDropboxFileIds.length ?? 0,
    searchableCount: auditedDocuments.filter((document) => document.status === "searchable").length,
    authorizedCount,
    bindingCount: eligibleBindingSourceRows.length,
    ...(latestAuditedSync ? { latestSyncRunId: latestAuditedSync.id } : {}),
  };

  const runs: MockRun[] = [
    ...syncRows.map((run) =>
      toRun({
        ...run,
        kind: "sync",
        sourceCount: run.metrics.listedFiles ?? 0,
        detail:
          run.errorMessage ??
          `${run.metrics.listedFiles ?? 0} listed · ${run.metrics.uploadedFiles ?? 0} indexed`,
      }),
    ),
    ...cleanupRows.map((run) =>
      toRun({
        ...run,
        kind: "cleanup",
        sourceCount: run.metrics.deletedFiles ?? 0,
        detail:
          run.errorMessage ??
          `${run.metrics.deletedFiles ?? 0} hosted files · ${run.metrics.deletedVectorStores ?? 0} vector stores removed`,
      }),
    ),
    ...retrievalRows.map((run) =>
      toRun({
        ...run,
        requestedAt: run.startedAt,
        kind: "retrieval",
        sourceCount: retrievalSourceCounts.get(run.id) ?? 0,
        detail: run.errorMessage ?? `${run.resultCount} retained passages`,
      }),
    ),
    ...chatRows.map(
      (run): MockRun => ({
        id: run.id,
        kind: "chat",
        status: "completed",
        startedAt: run.createdAt.toISOString(),
        completedAt: run.createdAt.toISOString(),
        ...(run.durationMs === null ? {} : { durationMs: run.durationMs }),
        sourceCount:
          run.retrievalRunId === null ? 0 : (retrievalSourceCounts.get(run.retrievalRunId) ?? 0),
        detail: `Grounded response · ${run.model ?? "configured model"}`,
        progress: 100,
      }),
    ),
    ...synthesisRows.map((run) =>
      toRun({
        ...run,
        requestedAt: run.createdAt,
        kind: "synthesis",
        sourceCount: synthesisSourceIds.get(run.id)?.length ?? 0,
        detail: run.errorMessage ?? run.recipe.replaceAll("_", " "),
      }),
    ),
    ...artifactRows.map(
      (artifact): MockRun => ({
        id: artifact.id,
        kind: "write",
        status:
          artifact.status === "written"
            ? "completed"
            : artifact.status === "failed"
              ? "failed"
              : artifact.status === "writing"
                ? "running"
                : "queued",
        startedAt: artifact.createdAt.toISOString(),
        ...(artifact.writtenAt ? { completedAt: artifact.writtenAt.toISOString() } : {}),
        ...(artifact.writtenAt
          ? { durationMs: artifact.writtenAt.valueOf() - artifact.createdAt.valueOf() }
          : {}),
        sourceCount: synthesisSourceIds.get(artifact.synthesisRunId)?.length ?? 0,
        detail:
          artifact.errorMessage ?? `${artifact.outputPath} and adjacent ${artifact.manifestPath}`,
        progress:
          artifact.status === "written" || artifact.status === "failed"
            ? 100
            : artifact.status === "writing"
              ? 70
              : 5,
      }),
    ),
  ]
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .slice(0, 50);

  const artifactBySynthesis = new Map(
    artifactRows.map((artifact) => [artifact.synthesisRunId, artifact]),
  );
  const syntheses: MockSynthesis[] = synthesisRows.map((run) => {
    const artifact = artifactBySynthesis.get(run.id);
    return {
      id: run.id,
      recipe: run.recipe,
      title: run.artifactTitle?.trim() || run.recipe.replaceAll("_", " "),
      markdown:
        run.finalMarkdown ??
        run.draftMarkdown ??
        (run.status === "failed"
          ? `Draft generation failed: ${run.errorMessage ?? "See the run record for details."}`
          : "Draft generation is queued. This view will update when citation validation completes."),
      sourceIds: synthesisSourceIds.get(run.id) ?? [],
      citations: synthesisCitationsByRun.get(run.id) ?? [],
      status:
        run.status === "completed"
          ? "completed"
          : run.status === "awaiting_approval"
            ? "awaiting_approval"
            : run.status === "approved"
              ? "approved"
              : run.status === "failed" || run.status === "cancelled"
                ? "failed"
                : run.status,
      createdAt: run.createdAt.toISOString(),
      ...(run.artifactKind
        ? { artifactKind: run.artifactKind as NonNullable<MockSynthesis["artifactKind"]> }
        : {}),
      coverageMode: run.coverageMode as NonNullable<MockSynthesis["coverageMode"]>,
      ...(artifact?.outputPath ? { artifactPath: artifact.outputPath } : {}),
      ...(artifact?.manifestPath ? { manifestPath: artifact.manifestPath } : {}),
      ...(artifact?.outputRevision ? { artifactRevision: artifact.outputRevision } : {}),
      provenance: {
        sourceSetHash: run.sourceSetHash,
        sourceCount: synthesisSourceIds.get(run.id)?.length ?? 0,
        citationCount: synthesisCitationsByRun.get(run.id)?.length ?? 0,
        regex: {
          baseDatabaseSha256: run.regexDatabaseSha256,
          overlaySha256: run.calibrationOverlaySha256,
          overlayVersion: run.calibrationOverlayVersion,
        },
        contextualAnnotation: {
          version: run.contextAnnotationVersion,
          method: run.contextAnnotationMethod,
          sourcePostureFilters: run.sourcePostureFilters,
          modalityFilters: run.polarityFilters,
        },
        queryExpansionProfile: run.queryExpansionProfile,
        ...(run.readingProtocolId
          ? {
              phase7: {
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
                validationIssueCodes: run.validationIssueCodes,
                approval:
                  run.approvedAt && run.approvedByUserId
                    ? {
                        approvedAt: run.approvedAt.toISOString(),
                        approvedByUserId: run.approvedByUserId,
                      }
                    : null,
              },
            }
          : {}),
        durableRecord: true,
      },
    };
  });

  const connection = connections[0];
  return {
    mode: "live",
    authenticated: true,
    connected: connection?.status === "active",
    accountName: connection?.accountName ?? null,
    privacyAccepted: consents[0]?.status === "accepted",
    sourceRoots: roots.map((root) => root.path),
    outputRoot: outputs[0]?.path ?? null,
    documents: liveDocuments,
    runs,
    syntheses,
    artifacts: artifactRows.flatMap((artifact) => {
      if (artifact.status !== "written") return [];
      return [
        {
          path: artifact.outputPath,
          revision: artifact.outputRevision ?? "unknown",
          bytes: artifact.bytes,
          kind: "markdown" as const,
        },
        {
          path: artifact.manifestPath,
          revision: artifact.manifestRevision ?? "unknown",
          bytes: 0,
          kind: "provenance" as const,
        },
      ];
    }),
    runtime: {
      executionMode: "Live Dropbox + OpenAI",
      ...(runtimeProfileRows[0]
        ? {
            readingProtocol: {
              id: runtimeProfileRows[0].id,
              version: runtimeProfileRows[0].version,
              sha256: runtimeProfileRows[0].sha256,
              enabled: runtimeProfileRows[0].enabled,
            },
            corpusArtifactEnabled: runtimeProfileRows[0].corpusArtifactEnabled,
          }
        : {}),
      ...(binding
        ? {
            corpus17BindingSha256: binding.sha256,
            ontologyRuntimeSha256: binding.ontologyRuntimeSha256,
          }
        : {}),
      corpus17Readiness,
    },
  };
}

function toDocumentStatus(
  documentStatus: (typeof documents.$inferSelect)["status"],
  ingestionStatus: (typeof documentVersions.$inferSelect)["ingestionStatus"] | null,
): MockDocument["status"] {
  if (documentStatus === "searchable" && ingestionStatus === "searchable") return "searchable";
  if (documentStatus === "unsupported" || documentStatus === "requires_ocr") return "unsupported";
  if (documentStatus === "error" || ingestionStatus === "failed") return "stale";
  return "pending";
}

function toRun(input: {
  id: string;
  kind: MockRun["kind"];
  status: (typeof syncRuns.$inferSelect)["status"];
  requestedAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  metrics: { durationMs?: number };
  sourceCount: number;
  detail: string;
}): MockRun {
  const startedAt = input.startedAt ?? input.requestedAt;
  return {
    id: input.id,
    kind: input.kind,
    status: toRunStatus(input.status),
    startedAt: startedAt.toISOString(),
    ...(input.completedAt ? { completedAt: input.completedAt.toISOString() } : {}),
    ...(input.metrics.durationMs !== undefined
      ? { durationMs: input.metrics.durationMs }
      : input.completedAt
        ? { durationMs: input.completedAt.valueOf() - startedAt.valueOf() }
        : {}),
    sourceCount: input.sourceCount,
    detail: input.detail,
    progress: toProgress(input.status),
  };
}

function toRunStatus(status: (typeof syncRuns.$inferSelect)["status"]): MockRun["status"] {
  if (status === "approved") return "running";
  return status;
}

function toProgress(status: (typeof syncRuns.$inferSelect)["status"]): number {
  if (status === "completed") return 100;
  if (status === "failed" || status === "cancelled") return 100;
  if (status === "awaiting_approval") return 85;
  if (status === "approved") return 90;
  if (status === "running") return 50;
  return 5;
}
