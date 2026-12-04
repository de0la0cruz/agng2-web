import { and, desc, eq, isNull } from "drizzle-orm";

import { loadCorpus17ReadingProtocol } from "@agng/ai";
import {
  auditEvents,
  corpusRoots,
  dropboxConnections,
  loadActiveCorpus17Binding,
  outputRoots,
  privacyConsents,
  type Database,
} from "@agng/db";
import { normalizeDropboxPath, type DropboxAdapter, type DropboxEntry } from "@agng/dropbox";
import {
  AUDITED_CORPUS_BOUNDARY_PROFILE,
  AUDITED_CORPUS_SOURCE_COUNT,
  auditedCorpusSourceContract,
} from "@agng/regex-ontology";

import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "./ontology-runtime";

export interface Corpus17PreflightResult {
  sourceRoot: string;
  expectedCount: typeof AUDITED_CORPUS_SOURCE_COUNT;
  matchedCount: number;
  ready: boolean;
  missing: string[];
  ambiguous: string[];
  unexpectedDirectFiles: Array<{ id: string; path: string; bytes: number }>;
  ledger: Array<{
    corpusId: string;
    expectedFilename: string;
    sourceSha256: string;
    providerFileId?: string;
    providerRevision?: string;
    providerContentHash?: string;
    path?: string;
    bytes?: number;
    inclusion: "include" | "missing" | "ambiguous";
  }>;
  activeRootId?: string;
  activeBoundaryProfile?: string;
  bindingSha256?: string;
  protocol: { id: string; version: string; sha256: string };
  ontology: { runtimeSha256: string; components: typeof ONTOLOGY_COMPONENTS };
}

export async function inspectCorpus17Preflight(input: {
  db: Database;
  tenantId: string;
  sourceRoot: string;
  adapter: DropboxAdapter;
}): Promise<Corpus17PreflightResult> {
  const sourceRoot = normalizeDropboxPath(input.sourceRoot);
  const listing = await input.adapter.listFolderSnapshot({
    path: sourceRoot,
    recursive: true,
    includeDeleted: false,
  });
  const directFiles = listing.entries.filter(
    (entry): entry is Extract<DropboxEntry, { kind: "file" }> =>
      entry.kind === "file" &&
      parentPath(entry.displayPath) === sourceRoot.toLocaleLowerCase("en-US"),
  );
  const expected = auditedCorpusSourceContract();
  const used = new Set<string>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const ledger = expected.map((source) => {
    const candidates = directFiles.filter(
      (file) =>
        normalizeAuditedFilename(file.displayPath.split("/").at(-1) ?? "") ===
        normalizeAuditedFilename(source.filename),
    );
    if (candidates.length === 0) {
      missing.push(`${source.corpus_id} · ${source.filename}`);
      return {
        corpusId: source.corpus_id,
        expectedFilename: source.filename,
        sourceSha256: source.source_sha256,
        inclusion: "missing" as const,
      };
    }
    if (candidates.length !== 1 || used.has(candidates[0]!.id)) {
      ambiguous.push(`${source.corpus_id} · ${source.filename}`);
      return {
        corpusId: source.corpus_id,
        expectedFilename: source.filename,
        sourceSha256: source.source_sha256,
        inclusion: "ambiguous" as const,
      };
    }
    const file = candidates[0]!;
    used.add(file.id);
    return {
      corpusId: source.corpus_id,
      expectedFilename: source.filename,
      sourceSha256: source.source_sha256,
      providerFileId: file.id,
      providerRevision: file.revision,
      ...(file.contentHash ? { providerContentHash: file.contentHash } : {}),
      path: file.displayPath,
      bytes: file.size,
      inclusion: "include" as const,
    };
  });
  const unexpectedDirectFiles = directFiles
    .filter((file) => !used.has(file.id))
    .map((file) => ({ id: file.id, path: file.displayPath, bytes: file.size }));
  const [root] = await input.db
    .select({
      id: corpusRoots.id,
      boundaryProfile: corpusRoots.boundaryProfile,
    })
    .from(corpusRoots)
    .where(
      and(
        eq(corpusRoots.tenantId, input.tenantId),
        eq(corpusRoots.normalizedPath, sourceRoot.toLocaleLowerCase("en-US")),
        isNull(corpusRoots.deletedAt),
      ),
    )
    .limit(1);
  const binding = root ? await loadActiveCorpus17Binding(input.db, input.tenantId, root.id) : null;
  const protocol = loadCorpus17ReadingProtocol();
  return {
    sourceRoot,
    expectedCount: AUDITED_CORPUS_SOURCE_COUNT,
    matchedCount: used.size,
    ready:
      used.size === AUDITED_CORPUS_SOURCE_COUNT && missing.length === 0 && ambiguous.length === 0,
    missing,
    ambiguous,
    unexpectedDirectFiles,
    ledger,
    ...(root ? { activeRootId: root.id, activeBoundaryProfile: root.boundaryProfile } : {}),
    ...(binding ? { bindingSha256: binding.bindingSha256 } : {}),
    protocol: {
      id: protocol.protocol.protocol_id,
      version: protocol.protocol.version,
      sha256: protocol.checksum,
    },
    ontology: { runtimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum, components: ONTOLOGY_COMPONENTS },
  };
}

export async function activateCorpus17Boundary(input: {
  db: Database;
  tenantId: string;
  userId: string;
  sourceRoot: string;
  adapter: DropboxAdapter;
}): Promise<Corpus17PreflightResult> {
  const preflight = await inspectCorpus17Preflight(input);
  if (!preflight.ready) {
    throw new Error(
      `The audited Corpus-18 boundary is incomplete: ${preflight.matchedCount}/${AUDITED_CORPUS_SOURCE_COUNT} exact metadata identities matched.`,
    );
  }
  const fileIds = preflight.ledger.flatMap((entry) =>
    entry.providerFileId ? [entry.providerFileId] : [],
  );
  if (
    fileIds.length !== AUDITED_CORPUS_SOURCE_COUNT ||
    new Set(fileIds).size !== AUDITED_CORPUS_SOURCE_COUNT
  ) {
    throw new Error("The audited Corpus-18 provider identities are not unique.");
  }
  await input.db.transaction(async (transaction) => {
    const [connection] = await transaction
      .select({ id: dropboxConnections.id })
      .from(dropboxConnections)
      .where(
        and(
          eq(dropboxConnections.tenantId, input.tenantId),
          eq(dropboxConnections.status, "active"),
        ),
      )
      .orderBy(desc(dropboxConnections.updatedAt))
      .limit(1)
      .for("update");
    if (!connection) throw new Error("Connect Dropbox before activating Corpus-18.");
    const [consent] = await transaction
      .select({ id: privacyConsents.id })
      .from(privacyConsents)
      .where(
        and(
          eq(privacyConsents.tenantId, input.tenantId),
          eq(privacyConsents.userId, input.userId),
          eq(privacyConsents.status, "accepted"),
        ),
      )
      .orderBy(desc(privacyConsents.acceptedAt))
      .limit(1);
    if (!consent)
      throw new Error("Accept the indexing privacy notice before activating Corpus-18.");
    const [output] = await transaction
      .select({ path: outputRoots.normalizedPath })
      .from(outputRoots)
      .where(
        and(
          eq(outputRoots.tenantId, input.tenantId),
          eq(outputRoots.isDefault, true),
          eq(outputRoots.status, "active"),
          isNull(outputRoots.deletedAt),
        ),
      )
      .limit(1);
    if (!output) throw new Error("Configure an active Dropbox output root first.");
    const normalizedSource = preflight.sourceRoot.toLocaleLowerCase("en-US");
    if (
      output.path === normalizedSource ||
      output.path.startsWith(`${normalizedSource}/`) ||
      normalizedSource.startsWith(`${output.path}/`)
    ) {
      throw new Error("The Corpus-18 source and output boundaries must not overlap.");
    }
    const [root] = await transaction
      .insert(corpusRoots)
      .values({
        tenantId: input.tenantId,
        connectionId: connection.id,
        name: "Corpus-18",
        displayPath: preflight.sourceRoot,
        normalizedPath: normalizedSource,
        recursive: true,
        boundaryProfile: AUDITED_CORPUS_BOUNDARY_PROFILE,
        includedDropboxFileIds: fileIds,
        status: "active",
        consentId: consent.id,
      })
      .onConflictDoUpdate({
        target: [corpusRoots.tenantId, corpusRoots.connectionId, corpusRoots.normalizedPath],
        set: {
          name: "Corpus-18",
          displayPath: preflight.sourceRoot,
          recursive: true,
          boundaryProfile: AUDITED_CORPUS_BOUNDARY_PROFILE,
          includedDropboxFileIds: fileIds,
          status: "active",
          consentId: consent.id,
          deletedAt: null,
          updatedAt: new Date(),
        },
      })
      .returning({ id: corpusRoots.id });
    if (!root) throw new Error("The Corpus-18 root could not be activated.");
    await transaction.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "corpus18.boundary.activated",
      resourceType: "corpus_root",
      resourceId: root.id,
      details: {
        sourceCount: fileIds.length,
        boundaryProfile: AUDITED_CORPUS_BOUNDARY_PROFILE,
        protocolSha256: preflight.protocol.sha256,
        ontologyRuntimeSha256: preflight.ontology.runtimeSha256,
      },
    });
  });
  return inspectCorpus17Preflight(input);
}

function normalizeAuditedFilename(filename: string): string {
  return filename
    .normalize("NFKC")
    .replace(/\(\d+\)(?=\.[^.]+$)/u, "")
    .toLocaleLowerCase("en-US");
}

function parentPath(path: string): string {
  const normalized = normalizeDropboxPath(path).toLocaleLowerCase("en-US");
  const index = normalized.lastIndexOf("/");
  return index <= 0 ? "/" : normalized.slice(0, index);
}
