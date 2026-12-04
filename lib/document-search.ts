import { searchDocuments } from "@agng/retrieval";
import type { ExactSearch } from "@agng/shared";

import type { MockDocument } from "./mock-store";

export function filterDocuments(
  documents: readonly MockDocument[],
  search: ExactSearch,
): MockDocument[] {
  const byId = new Map(documents.map((document) => [document.id, document]));
  return searchDocuments(
    documents.map((document) => ({
      identity: {
        tenantId: "tenant_search_boundary",
        corpusRootId: "corpus_search_boundary",
        documentId: document.id,
        dropboxFileId: document.dropboxFileId,
        dropboxRevision: document.revision,
        displayPath: document.path,
        sourceChecksum: document.checksum || "0".repeat(64),
        normalizedChecksum: document.checksum || "0".repeat(64),
        extension: document.extension,
      },
      filename: document.name,
      normalizedPath: document.path,
      modifiedAt: document.modifiedAt,
      // Unsupported content is still a valid metadata-search result. It is excluded
      // from passage retrieval elsewhere, but users must be able to find it and see
      // why it could not be indexed.
      tombstoned: false,
    })),
    search,
  )
    .flatMap((candidate) => {
      const document = byId.get(candidate.document.identity.documentId);
      return document ? [document] : [];
    })
    .slice(0, 200);
}
