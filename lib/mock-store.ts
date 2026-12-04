import { randomUUID } from "node:crypto";

import {
  FIELD_MODULATION_OVERLAY_SHA256,
  FIELD_MODULATION_OVERLAY_VERSION,
  SOURCE_FOLDER_FILE_COUNT,
  SOURCE_FOLDER_OVERLAY_ID,
  SOURCE_FOLDER_OVERLAY_SHA256,
  SOURCE_FOLDER_OVERLAY_VERSION,
} from "@agng/regex-ontology";
import type { ArtifactKind, CoverageMode } from "@agng/ai";
import { CONTEXTUAL_ANNOTATION_VERSION } from "@agng/retrieval/contextual-status";
import { CORPUS17_QUERY_EXPANSION_PROFILE } from "@agng/retrieval/types";
import { formatCitation, sha256, type Citation, type SynthesisRecipe } from "@agng/shared";
import type { ModalityPolarity, SourcePosture } from "@agng/retrieval";

import { composeOntologyGroundedPhilosophy } from "./ontology-philosophy";
import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "./ontology-runtime";
import { isRetryableRun } from "./run-actions";

export interface MockDocument {
  id: string;
  dropboxFileId: string;
  revision: string;
  name: string;
  path: string;
  extension: string;
  bytes: number;
  modifiedAt: string;
  status: "pending" | "searchable" | "unsupported" | "stale";
  selected: boolean;
  regexHits: number;
  checksum: string;
  corpus17Id?: string;
  serverAuthorized?: boolean;
}

export interface MockRun {
  id: string;
  kind: "sync" | "retrieval" | "chat" | "synthesis" | "write" | "cleanup";
  status: "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  sourceCount: number;
  detail: string;
  progress: number;
  retryOfRunId?: string;
}

export interface MockSynthesis {
  id: string;
  recipe: SynthesisRecipe;
  title: string;
  markdown: string;
  sourceIds: string[];
  citations: Citation[];
  status: "queued" | "running" | "awaiting_approval" | "approved" | "completed" | "failed";
  createdAt: string;
  artifactPath?: string;
  manifestPath?: string;
  artifactRevision?: string;
  provenance: Record<string, unknown>;
  artifactKind?: ArtifactKind;
  coverageMode?: CoverageMode;
}

export interface MockStoreSnapshot {
  mode: "mock" | "live";
  authenticated: boolean;
  connected: boolean;
  accountName: string | null;
  privacyAccepted: boolean;
  sourceRoots: string[];
  outputRoot: string | null;
  documents: MockDocument[];
  runs: MockRun[];
  syntheses: MockSynthesis[];
  artifacts: { path: string; revision: string; bytes: number; kind: "markdown" | "provenance" }[];
  runtime: {
    executionMode: "Live Dropbox + OpenAI" | "Mock/Test";
    readingProtocol?: { id: string; version: string; sha256: string; enabled: boolean };
    corpusArtifactEnabled?: boolean;
    ontologyRuntimeSha256?: string;
    corpus17BindingSha256?: string;
    corpus17Readiness?: {
      state:
        | "boundary_not_activated"
        | "boundary_incomplete"
        | "dropbox_disconnected"
        | "runtime_disabled"
        | "root_paused"
        | "sync_required"
        | "sync_queued"
        | "sync_running"
        | "sync_failed"
        | "binding_pending"
        | "binding_stale"
        | "ready";
      expectedCount: 18;
      activatedFileCount: number;
      searchableCount: number;
      authorizedCount: number;
      bindingCount: number;
      latestSyncRunId?: string;
    };
  };
}

const documentSeeds: MockDocument[] = [
  {
    id: "doc_regex_database",
    dropboxFileId: "id:agng-regex-database",
    revision: "6282609e",
    name: "Phenomenological_Differential_Topologics_Regex_Database.json",
    path: "/AGNG Sources/Phenomenological_Differential_Topologics_Regex_Database.json",
    extension: ".json",
    bytes: 246_825,
    modifiedAt: "2026-07-13T16:00:00.000Z",
    status: "pending",
    selected: false,
    regexHits: 0,
    checksum: "6282609efd8f88126b6cf4d7b81e82fa49b95d1125a98b21f51aacde7c5ee9d9",
  },
  {
    id: "doc_terms",
    dropboxFileId: "id:agng-terms",
    revision: "673675af",
    name: "Phenomenological_Differential_Topologics_Terms.txt",
    path: "/AGNG Sources/Phenomenological_Differential_Topologics_Terms.txt",
    extension: ".txt",
    bytes: 66_692,
    modifiedAt: "2026-07-13T16:00:00.000Z",
    status: "pending",
    selected: false,
    regexHits: 0,
    checksum: "673675af7ff6658ba350dacc3bde1d28917ba20a2df025db8d53926845d14607",
  },
  {
    id: "doc_regex_guide",
    dropboxFileId: "id:agng-regex-guide",
    revision: "c7730916",
    name: "Phenomenological_Differential_Topologics_Regex_Guide.md",
    path: "/AGNG Sources/Phenomenological_Differential_Topologics_Regex_Guide.md",
    extension: ".md",
    bytes: 2_009,
    modifiedAt: "2026-07-13T16:00:00.000Z",
    status: "pending",
    selected: false,
    regexHits: 0,
    checksum: "c7730916ae1819045feb410a2172cb1280b8c5dd7f113a259b6655826936efcc",
  },
];

class MockCorpusStore {
  private state: MockStoreSnapshot = this.initialState();

  snapshot(): MockStoreSnapshot {
    return structuredClone(this.state);
  }

  signIn(): MockStoreSnapshot {
    this.state.authenticated = true;
    return this.snapshot();
  }

  connect(): MockStoreSnapshot {
    this.state.connected = true;
    this.state.accountName = "Private AG:NG Dropbox";
    return this.snapshot();
  }

  configure(input: {
    sourceRoots: string[];
    outputRoot: string;
    privacyAccepted: boolean;
  }): MockStoreSnapshot {
    if (!input.privacyAccepted) throw new Error("Privacy acknowledgement is required before sync.");
    const sources = input.sourceRoots.map(normalizeDropboxPath);
    const output = normalizeDropboxPath(input.outputRoot);
    if (
      sources.some((source) => isSameOrNested(output, source) || isSameOrNested(source, output))
    ) {
      throw new Error("The output folder must be distinct from every source folder.");
    }
    this.state.privacyAccepted = true;
    this.state.sourceRoots = sources;
    this.state.outputRoot = output;
    return this.snapshot();
  }

  sync(): MockStoreSnapshot {
    if (!this.state.connected) throw new Error("Connect Dropbox before synchronization.");
    if (
      !this.state.privacyAccepted ||
      this.state.sourceRoots.length === 0 ||
      !this.state.outputRoot
    ) {
      throw new Error("Choose source/output folders and accept the privacy notice first.");
    }
    const startedAt = new Date().toISOString();
    this.state.documents = this.state.documents.map((document, index) => ({
      ...document,
      status: "searchable",
      selected: true,
      regexHits: [1_996, 1_996, 42][index] ?? 0,
    }));
    this.state.runs.unshift({
      id: `sync_${randomUUID()}`,
      kind: "sync",
      status: "completed",
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: 1_284,
      sourceCount: 3,
      detail: "3 revisions normalized, regex-indexed, and made searchable",
      progress: 100,
    });
    return this.snapshot();
  }

  searchDocuments(query: string): MockDocument[] {
    const normalized = query.normalize("NFKC").trim().toLocaleLowerCase("en-US");
    return this.state.documents.filter((document) =>
      normalized
        ? document.name.toLocaleLowerCase("en-US").includes(normalized) ||
          document.path.toLocaleLowerCase("en-US").includes(normalized) ||
          document.dropboxFileId.toLocaleLowerCase("en-US") === normalized
        : true,
    );
  }

  selectDocuments(documentIds: readonly string[]): MockStoreSnapshot {
    const selected = new Set(documentIds);
    this.state.documents = this.state.documents.map((document) => ({
      ...document,
      selected: selected.has(document.id),
    }));
    return this.snapshot();
  }

  chat(query: string): {
    answer: string;
    citations: Citation[];
    trace: { mode: "exact" | "regex" | "semantic"; title: string; detail: string }[];
    insufficient: boolean;
  } {
    const selected = this.state.documents.filter(
      (document) => document.selected && document.status === "searchable",
    );
    const startedAt = new Date().toISOString();
    const supported =
      selected.length > 0 &&
      /canonical|system name|inflection|ag:ng|antigod/iu.test(query) &&
      selected.some((document) =>
        ["doc_regex_guide", "doc_regex_database", "doc_terms"].includes(document.id),
      );
    const citations = supported ? buildCanonicalCitations(selected) : [];
    const citationDisplay = citations[0] ? ` ${formatCitation(citations[0])}` : "";
    const answer = supported
      ? `**Direct source statement.** The standard axiomatic name is **• AntiGod_:_NotGod •**, abbreviated **AG:NG**. The naming rule says **AntiGod_in_NotGod** and **Sir Aging** are inflections, not replacements. **AG|NG** is reserved for the all-caps inflection marking transcendent difference.${citationDisplay}\n\nNo broader factual claim follows from these lexical designations.`
      : `The selected evidence is insufficient to answer that question. I searched ${selected.length} selected document revision${selected.length === 1 ? "" : "s"} using exact metadata, ontology-regex, and semantic mock retrieval, but found no passage that directly supports an answer.`;
    this.state.runs.unshift({
      id: `chat_${randomUUID()}`,
      kind: "chat",
      status: "completed",
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: supported ? 742 : 188,
      sourceCount: selected.length,
      detail: supported ? `${citations.length} revision-backed citations` : "Insufficient evidence",
      progress: 100,
    });
    return {
      answer,
      citations,
      insufficient: !supported,
      trace: supported
        ? [
            {
              mode: "exact",
              title: "Authorized source boundary",
              detail: `${selected.length} exact Dropbox revisions; no inferred files added`,
            },
            {
              mode: "regex",
              title: "Canonical naming rule",
              detail:
                "Matched • AntiGod_:_NotGod •, AG:NG, AntiGod_in_NotGod, Sir Aging, and AG|NG",
            },
            {
              mode: "semantic",
              title: "Naming hierarchy passages",
              detail: "2 bounded passages returned inside the selected document filter",
            },
          ]
        : [
            {
              mode: "exact",
              title: "Authorized source boundary",
              detail: `${selected.length} selected Dropbox revisions searched`,
            },
            { mode: "regex", title: "Ontology search", detail: "No supporting term context" },
            { mode: "semantic", title: "Semantic search", detail: "No passage above threshold" },
          ],
    };
  }

  createSynthesis(input: {
    recipe: SynthesisRecipe;
    artifactKind?: ArtifactKind | undefined;
    title?: string | undefined;
    coverageMode?: CoverageMode | undefined;
    goal: string;
    outline: string;
    regexScope: string;
    categories: string[];
    sourcePostures?: SourcePosture[];
    modalityPolarities?: ModalityPolarity[];
  }): MockSynthesis {
    if (input.artifactKind && !this.state.runtime.corpusArtifactEnabled) {
      throw new Error("Corpus Artifact is disabled by the workspace runtime selector.");
    }
    const selected = this.state.documents.filter(
      (document) => document.selected && document.status === "searchable",
    );
    if (selected.length === 0) throw new Error("Select at least one searchable document revision.");
    const id = `syn_${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const citations = buildCanonicalCitations(selected);
    const canonicalCitation = citations[0] ? formatCitation(citations[0]) : "";
    const title = input.title?.trim() || recipeTitles[input.recipe];
    const sourceIndex = selected
      .map(
        (document) =>
          `- \`${document.path}\` · Dropbox rev \`${document.revision}\` · SHA-256 \`${document.checksum}\``,
      )
      .join("\n");
    const paper = composeOntologyGroundedPhilosophy(
      {
        recipe: input.recipe,
        artifactKind: input.artifactKind,
        title,
        coverageMode: input.coverageMode,
        goal: input.goal,
        outline: input.outline,
        regexScope: input.regexScope as
          | "recommended_high_specificity_alternation"
          | "curated_architecture_alternation"
          | "defined_terms_alternation"
          | "comprehensive_named_phrases_alternation",
        categories: input.categories,
        sourceLabels: selected.map((document) => `${document.name} ${document.path}`),
      },
      createdAt,
    );
    const markdown = `${paper}

## Source index

${sourceIndex}

${canonicalCitation ? `Canonical naming citation: ${canonicalCitation}` : ""}
`;
    const provenance = {
      schemaVersion: "agng-provenance-v2",
      run_id: id,
      workspace_id: "workspace_demo",
      corpus_root_id: "corpus_demo",
      output_path: null,
      output_dropbox_revision: null,
      model: "deterministic-mock-responses-v1",
      retrieval: {
        exact_document_filter: selected.map((document) => document.id),
        regex_scope: input.regexScope,
        regex_categories: input.categories,
        semantic_score_threshold: 0.2,
      },
      regex: {
        baseDatabaseSha256: "6282609efd8f88126b6cf4d7b81e82fa49b95d1125a98b21f51aacde7c5ee9d9",
        scopes: [input.regexScope],
        categories: input.categories,
        ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
        ontologyComponents: [...ONTOLOGY_COMPONENTS],
        sourceFolderOverlay: {
          id: SOURCE_FOLDER_OVERLAY_ID,
          version: SOURCE_FOLDER_OVERLAY_VERSION,
          sha256: SOURCE_FOLDER_OVERLAY_SHA256,
          fileCount: SOURCE_FOLDER_FILE_COUNT,
        },
      },
      calibration: {
        overlay: {
          sha256: FIELD_MODULATION_OVERLAY_SHA256,
          version: FIELD_MODULATION_OVERLAY_VERSION,
        },
        contextualAnnotation: {
          version: CONTEXTUAL_ANNOTATION_VERSION,
          methods: ["deterministic_rules"],
        },
        selectedFilters: {
          sourcePostures: input.sourcePostures ?? [],
          modalities: input.modalityPolarities ?? [],
        },
        queryExpansionProfile: CORPUS17_QUERY_EXPANSION_PROFILE,
      },
      sources: selected.map((document) => ({
        document_id: document.id,
        dropbox_file_id: document.dropboxFileId,
        path: document.path,
        revision: document.revision,
        checksum: document.checksum,
      })),
      retrieved_passages: citations.map((citation) => ({
        passage_id: citation.passageId,
        document_id: citation.document.documentId,
        locator: citation.locator,
        hash: citation.passageHash,
      })),
      prompt_template_version: `agng-${input.recipe.replaceAll("_", "-")}-v1`,
      application_version: "0.1.0",
      created_at: createdAt,
    };
    const synthesis: MockSynthesis = {
      id,
      recipe: input.recipe,
      title,
      markdown,
      sourceIds: selected.map((document) => document.id),
      citations,
      status: "awaiting_approval",
      createdAt,
      provenance,
      ...(input.artifactKind ? { artifactKind: input.artifactKind } : {}),
      coverageMode: input.coverageMode ?? "focused",
    };
    this.state.syntheses.unshift(synthesis);
    this.state.runs.unshift({
      id,
      kind: "synthesis",
      status: "awaiting_approval",
      startedAt: createdAt,
      durationMs: 1_943,
      sourceCount: selected.length,
      detail: `${title} draft; citation validation passed`,
      progress: 90,
    });
    return structuredClone(synthesis);
  }

  approveSynthesis(id: string): MockSynthesis {
    const synthesis = this.state.syntheses.find((candidate) => candidate.id === id);
    if (!synthesis) throw new Error("Synthesis run not found.");
    if (synthesis.status !== "awaiting_approval")
      throw new Error("Synthesis is not awaiting approval.");
    synthesis.status = "approved";
    synthesis.provenance = {
      ...synthesis.provenance,
      approved_at: new Date().toISOString(),
      approval_identity: synthesis.id,
    };
    return structuredClone(synthesis);
  }

  saveApprovedSynthesis(id: string): MockSynthesis {
    const synthesis = this.state.syntheses.find((candidate) => candidate.id === id);
    if (!synthesis) throw new Error("Synthesis run not found.");
    if (synthesis.status !== "approved") throw new Error("Synthesis is not approved.");
    if (!this.state.outputRoot) throw new Error("Configure an output folder before saving.");
    const date = new Date().toISOString().slice(0, 10);
    const shortId = synthesis.id.replace(/^syn_/u, "").slice(0, 8);
    const slug = synthesis.recipe.replaceAll("_", "-");
    const artifactPath = `${this.state.outputRoot}/${date}__${slug}__${shortId}.md`;
    const manifestPath = artifactPath.replace(/\.md$/u, ".provenance.json");
    const revision = sha256(`${artifactPath}:${synthesis.markdown}`).slice(0, 10);
    synthesis.status = "completed";
    synthesis.artifactPath = artifactPath;
    synthesis.manifestPath = manifestPath;
    synthesis.artifactRevision = revision;
    synthesis.provenance = {
      ...synthesis.provenance,
      output_path: artifactPath,
      output_dropbox_revision: revision,
      written_at: new Date().toISOString(),
    };
    this.state.artifacts.push(
      {
        path: artifactPath,
        revision,
        bytes: Buffer.byteLength(synthesis.markdown),
        kind: "markdown",
      },
      {
        path: manifestPath,
        revision: sha256(JSON.stringify(synthesis.provenance)).slice(0, 10),
        bytes: Buffer.byteLength(JSON.stringify(synthesis.provenance, null, 2)),
        kind: "provenance",
      },
    );
    const run = this.state.runs.find((candidate) => candidate.id === id);
    if (run) {
      run.status = "completed";
      run.completedAt = new Date().toISOString();
      run.progress = 100;
      run.detail = "Approved artifact and adjacent provenance manifest saved to mock Dropbox";
    }
    this.state.runs.unshift({
      id: `write_${randomUUID()}`,
      kind: "write",
      status: "completed",
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 81,
      sourceCount: synthesis.sourceIds.length,
      detail: `${artifactPath} and provenance manifest`,
      progress: 100,
    });
    return structuredClone(synthesis);
  }

  cancelRun(id: string): MockStoreSnapshot {
    const run = this.state.runs.find((candidate) => candidate.id === id);
    if (!run || !["queued", "running", "awaiting_approval"].includes(run.status)) {
      throw new Error("Run is not cancellable.");
    }
    run.status = "cancelled";
    run.completedAt = new Date().toISOString();
    const synthesis = this.state.syntheses.find((candidate) => candidate.id === id);
    if (synthesis) synthesis.status = "failed";
    return this.snapshot();
  }

  retryRun(id: string): { snapshot: MockStoreSnapshot; retriedRunId: string } {
    const run = this.state.runs.find((candidate) => candidate.id === id);
    if (!run || !isRetryableRun(run)) {
      throw new Error("Run is not retryable.");
    }
    const existing = this.state.runs.find((candidate) => candidate.retryOfRunId === id);
    if (existing) return { snapshot: this.snapshot(), retriedRunId: existing.id };
    const now = new Date().toISOString();
    const retriedRunId = `${run.kind === "sync" ? "sync" : "syn"}_${randomUUID()}`;
    if (run.kind === "synthesis") {
      const synthesis = this.state.syntheses.find((candidate) => candidate.id === run.id);
      if (!synthesis) throw new Error("The synthesis draft required for retry is unavailable.");
      const retrySynthesis = structuredClone(synthesis);
      delete retrySynthesis.artifactPath;
      delete retrySynthesis.manifestPath;
      delete retrySynthesis.artifactRevision;
      retrySynthesis.id = retriedRunId;
      retrySynthesis.status = "awaiting_approval";
      retrySynthesis.createdAt = now;
      retrySynthesis.provenance = {
        ...retrySynthesis.provenance,
        run_id: retriedRunId,
        created_at: now,
        retry_of_run_id: run.id,
        output_path: null,
        output_dropbox_revision: null,
      };
      this.state.syntheses.unshift(retrySynthesis);
    }
    const retryRun = structuredClone(run);
    delete retryRun.completedAt;
    retryRun.id = retriedRunId;
    retryRun.status = run.kind === "sync" ? "completed" : "awaiting_approval";
    retryRun.startedAt = now;
    retryRun.detail =
      run.kind === "sync"
        ? `Manual retry completed from ${run.id}`
        : `Manual retry draft completed from ${run.id}; citation validation passed`;
    retryRun.progress = run.kind === "sync" ? 100 : 90;
    retryRun.retryOfRunId = run.id;
    if (run.kind === "sync") {
      retryRun.completedAt = now;
      retryRun.durationMs = 1;
    }
    this.state.runs.unshift(retryRun);
    return { snapshot: this.snapshot(), retriedRunId };
  }

  disconnect(deleteData: boolean): MockStoreSnapshot {
    if (deleteData) this.state = this.initialState();
    else {
      this.state.connected = false;
      this.state.accountName = null;
      this.state.documents = this.state.documents.map((document) => ({
        ...document,
        status: "stale",
        selected: false,
      }));
    }
    return this.snapshot();
  }

  updatePhase7Runtime(enabled: boolean): MockStoreSnapshot {
    if (!this.state.runtime.readingProtocol) {
      throw new Error("The Phase 7 reading protocol is not provisioned.");
    }
    this.state.runtime.readingProtocol.enabled = enabled;
    this.state.runtime.corpusArtifactEnabled = enabled;
    return this.snapshot();
  }

  private initialState(): MockStoreSnapshot {
    return {
      mode: "mock",
      authenticated: false,
      connected: false,
      accountName: null,
      privacyAccepted: false,
      sourceRoots: [],
      outputRoot: null,
      documents: structuredClone(documentSeeds),
      runs: [],
      syntheses: [],
      artifacts: [],
      runtime: {
        executionMode: "Mock/Test",
        readingProtocol: {
          id: "agng-corpus18-reading-protocol-v2",
          version: "2.0.0",
          sha256: "3679c40940d2e7db78d875f23805087161fc18e3c29f9e71096f0fbc0c8d80c7",
          enabled: true,
        },
        corpusArtifactEnabled: true,
        ontologyRuntimeSha256: RUNTIME_ONTOLOGY.runtimeChecksum,
      },
    };
  }
}

function buildCanonicalCitations(selected: readonly MockDocument[]): Citation[] {
  const citations: Citation[] = [];
  const guide = selected.find((document) => document.id === "doc_regex_guide");
  if (guide) {
    const excerpt =
      "The standard axiomatic name is • AntiGod_:_NotGod •, abbreviated AG:NG. AntiGod_in_NotGod and Sir Aging are retained only as inflections. AG|NG is retained only as the all-caps inflection marking transcendent difference.";
    citations.push(
      citationFor(guide, "passage_guide_naming", excerpt, {
        heading: "Canonical naming rule",
        lineStart: 42,
        lineEnd: 42,
      }),
    );
  }
  const database = selected.find((document) => document.id === "doc_regex_database");
  if (database) {
    const excerpt = '"canonical_system_name": "• AntiGod_:_NotGod •", "canonical_acronym": "AG:NG"';
    citations.push(
      citationFor(database, "passage_database_identity", excerpt, { lineStart: 4, lineEnd: 5 }),
    );
  }
  return citations;
}

function citationFor(
  document: MockDocument,
  passageId: string,
  excerpt: string,
  locator: Citation["locator"],
): Citation {
  return {
    id: `citation_${passageId}`,
    passageId,
    document: {
      tenantId: "tenant_demo",
      corpusRootId: "corpus_demo",
      documentId: document.id,
      dropboxFileId: document.dropboxFileId,
      dropboxRevision: document.revision,
      displayPath: document.path,
      sourceChecksum: document.checksum,
      normalizedChecksum: document.checksum,
      extension: document.extension,
    },
    locator,
    excerpt,
    passageHash: sha256(excerpt),
  };
}

function normalizeDropboxPath(path: string): string {
  const normalized = path
    .normalize("NFC")
    .trim()
    .replace(/\\/gu, "/")
    .replace(/\/{2,}/gu, "/");
  if (
    !normalized.startsWith("/") ||
    normalized.includes("\0") ||
    /(?:^|\/)\.\.?($|\/)/u.test(normalized)
  ) {
    throw new Error("Dropbox paths must be absolute, normalized, and traversal-free.");
  }
  return normalized.length > 1 ? normalized.replace(/\/$/u, "") : normalized;
}

function isSameOrNested(candidate: string, root: string): boolean {
  const foldedCandidate = candidate.toLocaleLowerCase("en-US");
  const foldedRoot = root.toLocaleLowerCase("en-US");
  return foldedCandidate === foldedRoot || foldedCandidate.startsWith(`${foldedRoot}/`);
}

const recipeTitles: Record<SynthesisRecipe, string> = {
  synthetic_architecture: "Synthetic Architecture",
  comprehensive_synthesis: "Comprehensive Synthesis",
  glossary: "Canonical Glossary",
  cross_document_comparison: "Cross-Document Comparison",
  chronology: "Conceptual Chronology",
  contradiction_variant_map: "Contradiction and Variant Map",
  custom_synthesis: "Custom Synthesis",
};

declare global {
  var __agngMockStore: MockCorpusStore | undefined;
}

export const mockStore = globalThis.__agngMockStore ?? new MockCorpusStore();
if (process.env.NODE_ENV !== "production") globalThis.__agngMockStore = mockStore;

export function serializeCitation(citation: Citation): Citation & { display: string } {
  return { ...citation, display: formatCitation(citation) };
}
