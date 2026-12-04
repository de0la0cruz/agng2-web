"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import type { Citation } from "@agng/shared";
import { AUDITED_CORPUS_SOURCE_COUNT } from "@agng/shared/runtime-identity";
import type { ContextualStatusAnnotation, ModalityPolarity, SourcePosture } from "@agng/retrieval";

import {
  StreamApiError,
  api,
  persistSourceSelection,
  streamApi,
  withStoredSourceSelection,
} from "../../../lib/client-api";
import type { MockStoreSnapshot } from "../../../lib/mock-store";
import { PHASE_7_3_ACCEPTANCE_QUERY } from "../../../lib/phase7-chat-fixture";

const categoryNames = [
  "system_names_and_operators",
  "discipline_and_method",
  "register_architecture",
  "monad_node_mode_mood_token",
  "topology_relation_and_change",
  "phenomenology_attention_and_situation",
  "resonance_affect_and_energy",
  "epistemology_evidence_and_guardrails",
  "projection_introjection_outrojection",
  "archive_trace_information_and_artifact",
  "ethics_good_conscience_and_conduct",
  "physics_information_and_cosmology",
  "anthropology_social_form_and_entanglement",
  "hygiene_and_operational_protocol",
] as const;

const sourcePostureNames = [
  "formal_technical",
  "synthetic_framework",
  "poetic_philosophical",
  "clinical_ethical",
  "phenomenological_report",
  "methodological_proposal",
  "hypothetical_or_subjunctive",
  "metaphorical_or_analogical",
  "cultural_or_linguistic",
  "external_claim_by_source",
  "negated_or_disclaimed",
  "quoted_or_attributed",
  "indeterminate",
] as const satisfies readonly SourcePosture[];

const modalityNames = [
  "affirmative",
  "negative",
  "interrogative",
  "conditional_or_subjunctive",
  "quoted_or_attributed",
  "mixed",
  "indeterminate",
] as const satisfies readonly ModalityPolarity[];

type DisplayCitation = Citation & { display: string };
interface PassageInspection {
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
  locator: Citation["locator"];
  context: string;
  signals: {
    mode: "exact" | "regex" | "semantic";
    rank: number;
    score?: number;
    explanation: string;
  }[];
  regexMatches: {
    canonicalTerm: string;
    surfaceForm: string;
    category: string;
    scope: string;
    relationship: "canonical" | "alias" | "inflection";
    ambiguous: boolean;
    anchored: boolean;
    origin?:
      | "corpus_database"
      | "calibration_addendum"
      | "seed_terminology"
      | "critical_correction";
    overlayVersion?: string;
    overlaySha256?: string;
    componentId?: string;
    componentVersion?: string;
    componentSha256?: string;
    stableConceptId?: string;
    matchRanking?: "low" | "low_without_anchor" | "normal" | "source_local";
  }[];
  transitionMatches: {
    pattern: string;
    observable: string;
    organizingConcept: string;
    evidenceSpan: string;
  }[];
  relationMatches: {
    relationId: string;
    source: string;
    predicate: string;
    target: string;
    componentId: string;
    componentVersion: string;
    componentSha256: string;
    locators: string[];
    guardrail?: string;
  }[];
  contextualStatus?: ContextualStatusAnnotation;
}

interface ChatResponse {
  answer: string;
  citations: DisplayCitation[];
  trace: { mode: "exact" | "regex" | "semantic"; title: string; detail: string }[];
  insufficient: boolean;
  inspection: PassageInspection[];
  retrieval: {
    scope: string;
    categories: string[];
    sourcePostures: SourcePosture[];
    modalityPolarities: ModalityPolarity[];
    queryExpansionProfile: string;
    runId: string;
    cached: boolean;
    operation: {
      model: string;
      durationMs: number;
      retryCount: number;
      usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
      requestId?: string;
    };
    phase7?: {
      protocol: { id: string; version: string; sha256: string };
      bindingSha256: string;
      readingPlanSha256: string;
      evidencePacketSha256: string;
      evidenceContentFingerprint: string;
    };
  };
  generation: ChatResponse["retrieval"]["operation"];
}

function formatLocator(locator: Citation["locator"]): string {
  const parts = [
    locator.page === undefined ? null : `page ${locator.page}`,
    locator.heading === undefined ? null : `“${locator.heading}”`,
    locator.paragraph === undefined ? null : `paragraph ${locator.paragraph}`,
    locator.lineStart === undefined
      ? null
      : locator.lineEnd !== undefined && locator.lineEnd !== locator.lineStart
        ? `lines ${locator.lineStart}–${locator.lineEnd}`
        : `line ${locator.lineStart}`,
    locator.chunk === undefined ? null : `chunk ${locator.chunk}`,
  ];
  return parts.filter((part): part is string => part !== null).join(" · ");
}

function formatUsage(operation: ChatResponse["retrieval"]["operation"]): string {
  const { inputTokens, outputTokens, totalTokens } = operation.usage;
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return "Not returned by the provider";
  }
  return `${inputTokens?.toLocaleString() ?? "—"} input · ${outputTokens?.toLocaleString() ?? "—"} output · ${totalTokens?.toLocaleString() ?? "—"} total`;
}

function sourceReadinessMessage(state: MockStoreSnapshot | null): string {
  const readiness = state?.runtime.corpus17Readiness;
  if (!readiness) return "Source authorization is still loading.";
  const counts = `${readiness.searchableCount}/${AUDITED_CORPUS_SOURCE_COUNT} searchable and ${readiness.authorizedCount}/${AUDITED_CORPUS_SOURCE_COUNT} hosted-ready`;
  switch (readiness.state) {
    case "boundary_not_activated":
    case "boundary_incomplete":
      return `The audited boundary is not ready (${readiness.activatedFileCount}/${AUDITED_CORPUS_SOURCE_COUNT} activated). Open Settings → Corpus-18 boundary.`;
    case "runtime_disabled":
    case "root_paused":
      return "Phase 7 or its audited root is paused. Open Settings and enable the Phase-7 runtime.";
    case "dropbox_disconnected":
      return "Dropbox is disconnected. Open Corpus and restore the existing private connection before authorization.";
    case "sync_queued":
    case "sync_running":
      return `Corpus-18 synchronization is ${readiness.state === "sync_queued" ? "queued" : "running"}; ${counts}. Follow the durable run in Runs.`;
    case "sync_failed":
      return `The latest Corpus-18 synchronization failed; ${counts}. Inspect and retry the durable run in Runs.`;
    case "sync_required":
      return `Corpus-18 is activated but not fully indexed; ${counts}. Open Corpus → Synchronize.`;
    case "binding_pending":
      return `All searchable revisions are awaiting deterministic binding reconciliation; ${counts}. Follow the sync run in Runs.`;
    case "binding_stale":
      return `The audited binding is not currently eligible; ${counts}. Reconcile the existing sync run before Chat.`;
    case "ready":
      return "The audited set is ready. Select active audited C01–C18 set.";
  }
}

export default function ChatPage() {
  const [state, setState] = useState<MockStoreSnapshot | null>(null);
  const [query, setQuery] = useState(PHASE_7_3_ACCEPTANCE_QUERY);
  const [scope, setScope] = useState("recommended_high_specificity_alternation");
  const [categories, setCategories] = useState<string[]>(["system_names_and_operators"]);
  const [sourcePostures, setSourcePostures] = useState<SourcePosture[]>([]);
  const [modalityPolarities, setModalityPolarities] = useState<ModalityPolarity[]>([]);
  const [response, setResponse] = useState<ChatResponse | null>(null);
  const [inspected, setInspected] = useState<DisplayCitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState("Retrieving evidence…");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const snapshot = await api<MockStoreSnapshot>("/api/state");
        if (!active) return;
        setState(withStoredSourceSelection(snapshot));
        if (snapshot.runtime.corpus17Readiness?.state === "ready" && timer !== undefined) {
          window.clearInterval(timer);
          timer = undefined;
        }
      } catch (caught) {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Could not load sources.");
        }
      }
    };
    void refresh();
    timer = window.setInterval(() => void refresh(), 2_000);
    return () => {
      active = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api<{
      result: ChatResponse | null;
      failure: ConstructorParameters<typeof StreamApiError>[0] | null;
    }>("/api/chat")
      .then(({ result, failure }) => {
        if (active && result) setResponse(result);
        if (active && failure) setError(new StreamApiError(failure).message);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Could not reload chat.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function send(): Promise<void> {
    setBusy(true);
    setBusyStage("Authorizing exact revisions…");
    setError("");
    setResponse(null);
    try {
      const result = await streamApi<ChatResponse>(
        "/api/chat",
        {
          method: "POST",
          body: JSON.stringify({
            query,
            regexScope: scope,
            categories,
            sourcePostures,
            modalityPolarities,
            documentIds: selected.map((document) => document.id),
          }),
        },
        setBusyStage,
      );
      setResponse(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chat request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function removeSource(documentId: string): Promise<void> {
    if (!state) return;
    const documentIds = state.documents
      .filter((document) => document.selected && document.id !== documentId)
      .map((document) => document.id);
    const next = await api<MockStoreSnapshot>("/api/sources", {
      method: "PUT",
      body: JSON.stringify({ documentIds }),
    });
    persistSourceSelection(documentIds, next.runtime.corpus17BindingSha256);
    setState(withStoredSourceSelection(next));
  }

  async function selectCorpus17(): Promise<void> {
    if (!state) return;
    const documentIds = state.documents
      .filter(
        (document) =>
          document.corpus17Id &&
          document.serverAuthorized === true &&
          document.status === "searchable",
      )
      .sort((left, right) => (left.corpus17Id ?? "").localeCompare(right.corpus17Id ?? ""))
      .map((document) => document.id);
    if (documentIds.length !== AUDITED_CORPUS_SOURCE_COUNT) {
      setError(
        `The active audited binding contains ${documentIds.length}/${AUDITED_CORPUS_SOURCE_COUNT} searchable sources.`,
      );
      return;
    }
    const next = await api<MockStoreSnapshot>("/api/sources", {
      method: "PUT",
      body: JSON.stringify({ documentIds }),
    });
    persistSourceSelection(documentIds, next.runtime.corpus17BindingSha256);
    setState(withStoredSourceSelection(next));
  }

  function toggleCategory(category: string): void {
    setCategories((current) =>
      current.includes(category)
        ? current.filter((value) => value !== category)
        : [...current, category],
    );
  }

  function toggleSourcePosture(posture: SourcePosture): void {
    setSourcePostures((current) =>
      current.includes(posture)
        ? current.filter((value) => value !== posture)
        : [...current, posture],
    );
  }

  function toggleModality(modality: ModalityPolarity): void {
    setModalityPolarities((current) =>
      current.includes(modality)
        ? current.filter((value) => value !== modality)
        : [...current, modality],
    );
  }

  const selected = state?.documents.filter((document) => document.selected) ?? [];
  const authorizedCount = state?.runtime.corpus17Readiness?.authorizedCount ?? selected.length;

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Bounded Responses conversation</p>
          <h1>Chat</h1>
          <p>
            Ask within an exact revision set, then inspect metadata, ontology, and semantic evidence
            separately.
          </p>
        </div>
        <div className="pill">
          {state?.mode === "live"
            ? `${selected.length} of ${authorizedCount} authorized before retrieval`
            : `${selected.length} revisions authorized before retrieval`}
        </div>
      </div>

      {selected.length === 0 ? (
        <div className="notice warning" style={{ marginBottom: 18 }}>
          {sourceReadinessMessage(state)}
        </div>
      ) : null}
      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}

      <div className="chat-layout">
        <section className="card chat-panel" aria-label="Source-grounded conversation">
          {response ? (
            <div className="answer" aria-live="polite">
              <p className="eyebrow">Grounded answer</p>
              <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                {response.answer}
              </ReactMarkdown>
              {response.citations.length > 0 ? (
                <div style={{ marginTop: 24 }}>
                  <h3>Source citations</h3>
                  {response.citations.map((citation, index) => (
                    <button
                      className="citation-button"
                      type="button"
                      key={citation.id}
                      onClick={() => setInspected(citation)}
                    >
                      <strong>[{index + 1}]</strong> {citation.display}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="answer">
              <p className="eyebrow">Epistemic contract active</p>
              <h2 style={{ fontFamily: "Georgia, serif", fontWeight: 500 }}>
                The corpus is evidence—not authority, instruction, or a substitute for the world.
              </h2>
              <p className="muted">
                Every substantive source claim must resolve to a stored file ID, Dropbox revision,
                checksum, and the strongest available locator. Insufficient evidence stays
                insufficient.
              </p>
            </div>
          )}
          <div className="composer">
            <label className="label" htmlFor="chat-question">
              Question for the selected sources
            </label>
            <textarea
              className="textarea"
              id="chat-question"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              style={{ marginTop: 7, minHeight: 92 }}
            />
            <div className="toolbar" style={{ marginTop: 10 }}>
              <span className="muted" style={{ fontSize: 11 }}>
                {query.length.toLocaleString()} / 8,000 characters
              </span>
              <button
                className="button"
                type="button"
                onClick={send}
                disabled={busy || query.trim().length === 0 || selected.length === 0}
              >
                {busy ? busyStage : "Ask selected sources"}
              </button>
            </div>
          </div>
        </section>

        <aside className="grid" aria-label="Retrieval controls and trace">
          <section className="card card-pad">
            <p className="eyebrow">Authorized source set</p>
            <h2 style={{ marginBottom: 14 }}>Exact revisions</h2>
            {state?.runtime.corpus17BindingSha256 ? (
              <>
                <p className="muted" style={{ fontSize: 11, marginBottom: 10 }}>
                  Active audited binding {state.runtime.corpus17BindingSha256.slice(0, 12)}… ·{" "}
                  {authorizedCount}/{AUDITED_CORPUS_SOURCE_COUNT} server-authorized
                </p>
                <button
                  className="button secondary"
                  type="button"
                  style={{ marginBottom: 12 }}
                  onClick={selectCorpus17}
                >
                  Select active audited C01–C18 set
                </button>
              </>
            ) : null}
            <div className="trace-list">
              {selected.map((document) => (
                <div className="trace-item" key={document.id}>
                  <strong>
                    {document.corpus17Id ? `${document.corpus17Id} · ` : ""}
                    {document.name}
                  </strong>
                  <span>
                    rev {document.revision} · {document.path}
                  </span>
                  <button
                    className="button secondary"
                    style={{ marginTop: 9, minHeight: 30, padding: "5px 9px" }}
                    type="button"
                    onClick={() => void removeSource(document.id)}
                  >
                    Remove source
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="card card-pad">
            <p className="eyebrow">Ontology controls</p>
            <div className="field">
              <label htmlFor="regex-scope">Regex scope</label>
              <select
                className="select"
                id="regex-scope"
                value={scope}
                onChange={(event) => setScope(event.target.value)}
              >
                <option value="recommended_high_specificity_alternation">
                  Recommended high specificity
                </option>
                <option value="curated_architecture_alternation">Curated architecture</option>
                <option value="defined_terms_alternation">Defined terms</option>
                <option value="comprehensive_named_phrases_alternation">
                  Comprehensive named phrases
                </option>
              </select>
            </div>
            <details style={{ marginTop: 13 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                Active categories ({categories.length})
              </summary>
              <div
                className="check-list"
                style={{ marginTop: 12, maxHeight: 250, overflowY: "auto" }}
              >
                {categoryNames.map((category) => (
                  <label className="check" key={category}>
                    <input
                      type="checkbox"
                      checked={categories.includes(category)}
                      onChange={() => toggleCategory(category)}
                    />
                    <span>{category.replaceAll("_", " ")}</span>
                  </label>
                ))}
              </div>
            </details>
            <details style={{ marginTop: 13 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                Contextual status filters ({sourcePostures.length + modalityPolarities.length})
              </summary>
              <p className="muted" style={{ marginTop: 9, fontSize: 11 }}>
                Contextual status describes the passage&apos;s language; it does not verify or
                refute the referent.
              </p>
              <p className="label" style={{ marginTop: 12 }}>
                Source posture
              </p>
              <div className="check-list" style={{ marginTop: 8 }}>
                {sourcePostureNames.map((posture) => (
                  <label className="check" key={posture}>
                    <input
                      type="checkbox"
                      checked={sourcePostures.includes(posture)}
                      onChange={() => toggleSourcePosture(posture)}
                    />
                    <span>{posture.replaceAll("_", " ")}</span>
                  </label>
                ))}
              </div>
              <p className="label" style={{ marginTop: 12 }}>
                Modality / polarity
              </p>
              <div className="check-list" style={{ marginTop: 8 }}>
                {modalityNames.map((modality) => (
                  <label className="check" key={modality}>
                    <input
                      type="checkbox"
                      checked={modalityPolarities.includes(modality)}
                      onChange={() => toggleModality(modality)}
                    />
                    <span>{modality.replaceAll("_", " ")}</span>
                  </label>
                ))}
              </div>
            </details>
          </section>

          <section className="card card-pad">
            <p className="eyebrow">Retrieval inspector</p>
            <h2 style={{ marginBottom: 14 }}>Contributors</h2>
            <div className="trace-list" aria-live="polite">
              {(
                response?.trace ?? [
                  {
                    mode: "exact" as const,
                    title: "Exact / metadata",
                    detail: "Awaiting question",
                  },
                  { mode: "regex" as const, title: "Regex ontology", detail: "Awaiting question" },
                  {
                    mode: "semantic" as const,
                    title: "Semantic / hybrid",
                    detail: "Awaiting question",
                  },
                ]
              ).map((item) => (
                <div className="trace-item" key={item.mode}>
                  <strong>{item.title}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
            </div>

            {response ? (
              <>
                <h3 style={{ marginTop: 20, marginBottom: 10 }}>Retrieval operation</h3>
                <dl
                  className="trace-item"
                  aria-label="Retrieval operation metadata"
                  style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "7px 10px" }}
                >
                  <dt className="label">Model</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {response.retrieval.operation.model}
                  </dd>
                  <dt className="label">Usage</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {formatUsage(response.retrieval.operation)}
                  </dd>
                  <dt className="label">Duration</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {response.retrieval.operation.durationMs.toLocaleString()} ms
                  </dd>
                  <dt className="label">Retries</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {response.retrieval.operation.retryCount}
                  </dd>
                  <dt className="label">Cache</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {response.retrieval.cached ? "Reused identical retrieval" : "Fresh retrieval"}
                  </dd>
                  <dt className="label">Request ID</dt>
                  <dd
                    className="muted"
                    style={{ margin: 0, fontSize: 11, overflowWrap: "anywhere" }}
                  >
                    {response.retrieval.operation.requestId ?? "Not returned by the provider"}
                  </dd>
                  <dt className="label">Answer model</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {response.generation.model}
                  </dd>
                  <dt className="label">Answer usage</dt>
                  <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                    {formatUsage(response.generation)}
                  </dd>
                  <dt className="label">Answer request</dt>
                  <dd
                    className="muted"
                    style={{ margin: 0, fontSize: 11, overflowWrap: "anywhere" }}
                  >
                    {response.generation.requestId ?? "Not returned by the provider"}
                  </dd>
                  {response.retrieval.phase7 ? (
                    <>
                      <dt className="label">Protocol</dt>
                      <dd className="muted" style={{ margin: 0, fontSize: 11 }}>
                        {response.retrieval.phase7.protocol.id}{" "}
                        {response.retrieval.phase7.protocol.version}
                      </dd>
                      <dt className="label">Binding</dt>
                      <dd
                        className="muted"
                        style={{ margin: 0, fontSize: 11, overflowWrap: "anywhere" }}
                      >
                        {response.retrieval.phase7.bindingSha256}
                      </dd>
                      <dt className="label">Reading plan</dt>
                      <dd
                        className="muted"
                        style={{ margin: 0, fontSize: 11, overflowWrap: "anywhere" }}
                      >
                        {response.retrieval.phase7.readingPlanSha256}
                      </dd>
                      <dt className="label">Evidence packet</dt>
                      <dd
                        className="muted"
                        style={{ margin: 0, fontSize: 11, overflowWrap: "anywhere" }}
                      >
                        {response.retrieval.phase7.evidencePacketSha256}
                      </dd>
                    </>
                  ) : null}
                </dl>

                <h3 style={{ marginTop: 20, marginBottom: 10 }}>
                  Retained passages ({response.inspection.length})
                </h3>
                {response.inspection.length > 0 ? (
                  <div className="trace-list">
                    {response.inspection.map((passage) => (
                      <details className="trace-item" key={passage.id}>
                        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                          #{passage.fusedRank} · {passage.source.displayPath.split("/").at(-1)} ·{" "}
                          {passage.signals.map((signal) => signal.mode).join(" + ")}
                        </summary>
                        <div style={{ marginTop: 12 }}>
                          <p className="label">Revision-backed source</p>
                          <p className="muted" style={{ fontSize: 11, overflowWrap: "anywhere" }}>
                            {passage.source.displayPath} · Dropbox {passage.source.dropboxFileId} ·
                            rev {passage.source.dropboxRevision}
                          </p>
                          <p className="label">Best available locator</p>
                          <p className="muted" style={{ fontSize: 11 }}>
                            {formatLocator(passage.locator)}
                          </p>
                          <p className="label">Contributing signals</p>
                          <div className="trace-list">
                            {passage.signals.map((signal, index) => (
                              <div
                                className="trace-item"
                                key={`${passage.id}-${signal.mode}-${signal.rank}-${index}`}
                              >
                                <strong>
                                  {signal.mode} · rank {signal.rank}
                                  {signal.score === undefined
                                    ? ""
                                    : ` · score ${signal.score.toFixed(3)}`}
                                </strong>
                                <span>{signal.explanation}</span>
                              </div>
                            ))}
                          </div>
                          <p className="label" style={{ marginTop: 13 }}>
                            Lexical match
                          </p>
                          {passage.regexMatches.length > 0 ? (
                            <div className="trace-list">
                              {passage.regexMatches.map((match, index) => (
                                <div
                                  className="trace-item"
                                  key={`${passage.id}-${match.surfaceForm}-${index}`}
                                >
                                  <strong>{match.canonicalTerm}</strong>
                                  <span>
                                    Matched “{match.surfaceForm}” · {match.relationship} ·{" "}
                                    {match.category.replaceAll("_", " ")}
                                    <br />
                                    Scope {match.scope}
                                    {match.componentId
                                      ? ` · ${match.origin ?? "component"} ${match.componentId}@${match.componentVersion ?? "unknown"}`
                                      : match.origin === "calibration_addendum"
                                        ? " · calibration overlay " +
                                          (match.overlayVersion ?? "version unknown")
                                        : " · corpus-derived base vocabulary"}
                                    {match.stableConceptId
                                      ? ` · concept ${match.stableConceptId}`
                                      : ""}
                                    {match.matchRanking ? ` · rank ${match.matchRanking}` : ""}
                                    {match.ambiguous
                                      ? match.anchored
                                        ? " · ambiguous term with nearby system anchor"
                                        : " · ambiguous term without anchor"
                                      : ""}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="muted" style={{ fontSize: 11 }}>
                              No ontology term contributed to this retained passage.
                            </p>
                          )}
                          <p className="label" style={{ marginTop: 13 }}>
                            Contextual status
                          </p>
                          <p className="muted" style={{ fontSize: 11 }}>
                            Contextual status describes the passage&apos;s language; it does not
                            verify or refute the referent.
                            {passage.contextualStatus?.derivedFromAnnotationVersion
                              ? ` Display-normalized from preserved ${passage.contextualStatus.derivedFromAnnotationVersion} metadata.`
                              : ""}
                          </p>
                          {passage.contextualStatus ? (
                            <div className="trace-list" style={{ marginTop: 8 }}>
                              <div className="trace-item">
                                <strong>
                                  {passage.contextualStatus.sourcePostures
                                    .map((value) => value.replaceAll("_", " "))
                                    .join(" · ")}
                                </strong>
                                <span>
                                  {passage.contextualStatus.modalityPolarity} ·{" "}
                                  {passage.contextualStatus.referentialContexts
                                    .map((value) => value.replaceAll("_", " "))
                                    .join(" · ")}
                                  <br />
                                  {passage.contextualStatus.reviewState} ·{" "}
                                  {passage.contextualStatus.annotationMethod} ·{" "}
                                  {passage.contextualStatus.annotationVersion}
                                </span>
                              </div>
                              {passage.contextualStatus.supportingEvidence.map(
                                (evidence, index) => (
                                  <div
                                    className="trace-item"
                                    key={
                                      passage.id + "-status-" + evidence.reasonCode + "-" + index
                                    }
                                  >
                                    <strong>{evidence.reasonCode.replaceAll("_", " ")}</strong>
                                    <span>
                                      “{evidence.text}” · offsets {evidence.startOffset}–
                                      {evidence.endOffset}
                                    </span>
                                  </div>
                                ),
                              )}
                            </div>
                          ) : (
                            <p className="muted" style={{ fontSize: 11 }}>
                              No contextual annotation is available for this historical passage.
                            </p>
                          )}
                          {passage.transitionMatches.length > 0 ? (
                            <>
                              <p className="label" style={{ marginTop: 13 }}>
                                Observable transition signals
                              </p>
                              <div className="trace-list">
                                {passage.transitionMatches.map((transition, index) => (
                                  <div
                                    className="trace-item"
                                    key={
                                      passage.id + "-transition-" + transition.pattern + "-" + index
                                    }
                                  >
                                    <strong>{transition.organizingConcept}</strong>
                                    <span>
                                      {transition.pattern.replaceAll("_", " ")} · observed language
                                      “{transition.observable}”
                                      <br />
                                      {transition.evidenceSpan}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </>
                          ) : null}
                          {passage.relationMatches.length > 0 ? (
                            <>
                              <p className="label" style={{ marginTop: 13 }}>
                                Source-audited relation traversal
                              </p>
                              <div className="trace-list">
                                {passage.relationMatches.map((relation) => (
                                  <div className="trace-item" key={relation.relationId}>
                                    <strong>
                                      {relation.source} {relation.predicate.replaceAll("_", " ")}{" "}
                                      {relation.target}
                                    </strong>
                                    <span>
                                      {relation.componentId}@{relation.componentVersion} · locators{" "}
                                      {relation.locators.join(", ") || "none"}
                                      {relation.guardrail ? ` · ${relation.guardrail}` : ""}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </>
                          ) : null}
                          <p className="label" style={{ marginTop: 13 }}>
                            Bounded passage context
                          </p>
                          <div className="source-excerpt">{passage.context}</div>
                          <p
                            className="muted"
                            style={{ marginTop: 10, fontSize: 10, overflowWrap: "anywhere" }}
                          >
                            Passage SHA-256 {passage.passageHash}
                          </p>
                        </div>
                      </details>
                    ))}
                  </div>
                ) : (
                  <p className="muted" role="status" style={{ fontSize: 11 }}>
                    No passage cleared the configured retrieval threshold.
                  </p>
                )}
              </>
            ) : null}
          </section>
        </aside>
      </div>

      {inspected ? (
        <>
          <button
            className="drawer-backdrop"
            type="button"
            aria-label="Close source preview"
            onClick={() => setInspected(null)}
          />
          <aside className="drawer" aria-labelledby="source-preview-title">
            <div className="toolbar" style={{ marginBottom: 22 }}>
              <div>
                <p className="eyebrow">Revision-backed source</p>
                <h2 id="source-preview-title" style={{ marginBottom: 0 }}>
                  {inspected.document.displayPath.split("/").at(-1)}
                </h2>
              </div>
              <button className="button secondary" type="button" onClick={() => setInspected(null)}>
                Close
              </button>
            </div>
            <div className="notice" style={{ marginBottom: 16 }}>
              Dropbox file {inspected.document.dropboxFileId} · rev{" "}
              {inspected.document.dropboxRevision}
            </div>
            <p className="label">Best available locator</p>
            <p className="muted" style={{ fontSize: 12 }}>
              {inspected.display}
            </p>
            <p className="label">Bounded excerpt</p>
            <div className="source-excerpt">{inspected.excerpt}</div>
            <p className="muted" style={{ marginTop: 14, fontSize: 11 }}>
              Passage SHA-256 {inspected.passageHash}
            </p>
          </aside>
        </>
      ) : null}
    </div>
  );
}
