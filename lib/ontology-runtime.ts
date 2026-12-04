import {
  FIELD_MODULATION_OVERLAY_SHA256,
  FIELD_MODULATION_OVERLAY_VERSION,
  ONTOLOGY_DATABASE_SHA256,
  RegexOntology,
  SOURCE_FOLDER_FILE_COUNT,
  SOURCE_FOLDER_OVERLAY_ID,
  SOURCE_FOLDER_OVERLAY_SHA256,
  SOURCE_FOLDER_OVERLAY_VERSION,
  loadOntologyDatabase,
  loadRegexLibrarySuiteRegistry,
} from "@agng/regex-ontology";

const ONTOLOGY_DATABASE = loadOntologyDatabase();

export const RUNTIME_ONTOLOGY = new RegexOntology(ONTOLOGY_DATABASE);

// Loaded, not restated: loadRegexLibrarySuiteRegistry re-checksums the registry and
// its C01-C18 archive catalog on read, so a drifted pin fails at module load.
export const RUNTIME_LIBRARY = loadRegexLibrarySuiteRegistry(ONTOLOGY_DATABASE.path);

export const ONTOLOGY_COMPONENTS = Object.freeze([
  {
    kind: "base",
    id: "immutable-regex-database",
    version: "2026-07-13",
    sha256: ONTOLOGY_DATABASE_SHA256,
  },
  {
    kind: "calibration",
    id: "field-modulation",
    version: FIELD_MODULATION_OVERLAY_VERSION,
    sha256: FIELD_MODULATION_OVERLAY_SHA256,
  },
  ...RUNTIME_ONTOLOGY.terminologyComponentIdentities.map((component) => ({
    kind: component.kind,
    id: component.id,
    version: component.version,
    sha256: component.checksum,
  })),
  {
    kind: "source_folder_calibration",
    id: SOURCE_FOLDER_OVERLAY_ID,
    version: SOURCE_FOLDER_OVERLAY_VERSION,
    sha256: SOURCE_FOLDER_OVERLAY_SHA256,
    fileCount: SOURCE_FOLDER_FILE_COUNT,
  },
  {
    kind: "library_suite_registry",
    id: RUNTIME_LIBRARY.registry.registry_id,
    version: RUNTIME_LIBRARY.registry.registry_version,
    sha256: RUNTIME_LIBRARY.checksum,
    foundation: RUNTIME_LIBRARY.registry.live_foundation.path,
    fileCount: RUNTIME_LIBRARY.registry.live_foundation.file_count,
    archivedHistory: RUNTIME_LIBRARY.registry.archived_history.path,
    archivedPredecessor: RUNTIME_LIBRARY.registry.archived_predecessors[0]?.path,
  },
]);

/**
 * What the comprehensive Edgar registry measured over the live corpus. Reported so
 * a caller can see coverage without reading the 291-file corpus itself. Counts are
 * lexical correspondences, never truth verdicts.
 */
export const ONTOLOGY_COVERAGE = Object.freeze({
  registryId: RUNTIME_LIBRARY.registry.registry_id,
  registryVersion: RUNTIME_LIBRARY.registry.registry_version,
  corpusFiles: RUNTIME_LIBRARY.registry.live_foundation.file_count,
  corpusBytes: RUNTIME_LIBRARY.registry.live_foundation.corpus_bytes,
  corpusWords: RUNTIME_LIBRARY.registry.live_foundation.corpus_words,
  priorTermsAttested: RUNTIME_LIBRARY.registry.coverage.prior_terms_attested_in_corpus,
  normalizedPriorTerms: RUNTIME_LIBRARY.registry.coverage.normalized_prior_terms,
  totalOccurrences: RUNTIME_LIBRARY.registry.coverage.total_prior_term_occurrences,
  nonClaim: RUNTIME_LIBRARY.registry.coverage.non_claim,
});
