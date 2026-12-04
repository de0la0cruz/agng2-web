"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import type { ArtifactKind, CoverageMode } from "@agng/ai";
import type { SynthesisRecipe } from "@agng/shared";
import { AUDITED_CORPUS_SOURCE_COUNT } from "@agng/shared/runtime-identity";
import type { ModalityPolarity, SourcePosture } from "@agng/retrieval";

import { api, persistSourceSelection, withStoredSourceSelection } from "../../../lib/client-api";
import type { MockStoreSnapshot, MockSynthesis } from "../../../lib/mock-store";

const recipes: { id: SynthesisRecipe; title: string; description: string }[] = [
  {
    id: "synthetic_architecture",
    title: "Synthetic Architecture",
    description: "Operators, registers, topology, ethics, archive, and guardrails.",
  },
  {
    id: "comprehensive_synthesis",
    title: "Comprehensive Synthesis",
    description: "Reader-facing integration with traceable claims.",
  },
  {
    id: "glossary",
    title: "Glossary",
    description: "Terms, aliases, attested definitions, conflicts, and locations.",
  },
  {
    id: "cross_document_comparison",
    title: "Cross-Document Comparison",
    description: "Agreements, changes, reversals, and open questions.",
  },
  {
    id: "chronology",
    title: "Chronology",
    description: "Dated conceptual development when sources support it.",
  },
  {
    id: "contradiction_variant_map",
    title: "Contradiction & Variant Map",
    description: "Incompatibilities and possible reconciliations without forced closure.",
  },
  {
    id: "custom_synthesis",
    title: "Custom Synthesis",
    description: "A bounded artifact guided by your goal and outline.",
  },
];

const artifactProfiles: { id: ArtifactKind; title: string; description: string }[] = [
  { id: "monograph", title: "Monograph", description: "A sustained, sectioned argument." },
  {
    id: "dictionary_entry",
    title: "Dictionary entry",
    description: "A bounded term, senses, relations, variants, and evidence record.",
  },
  { id: "summary", title: "Summary", description: "A concise source-grounded orientation." },
  { id: "synthesis", title: "Synthesis", description: "An integrated cross-source account." },
  { id: "mental_map", title: "Mental map", description: "A structured cognitive overview." },
  {
    id: "conceptual_framework_map",
    title: "Conceptual framework map",
    description: "Concept, sense, relation, and guardrail architecture.",
  },
  { id: "schema", title: "Schema", description: "A typed structural representation." },
  { id: "flowchart", title: "Flowchart", description: "A bounded, evidence-qualified flow." },
];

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

export default function SynthesizePage() {
  const [state, setState] = useState<MockStoreSnapshot | null>(null);
  const [recipe, setRecipe] = useState<SynthesisRecipe>("custom_synthesis");
  const [artifactKind, setArtifactKind] = useState<ArtifactKind>("synthesis");
  const [artifactTitle, setArtifactTitle] = useState("Corpus-18 Source-Grounded Synthesis");
  const [coverageMode, setCoverageMode] = useState<CoverageMode>("focused");
  const [goal, setGoal] = useState(
    "Organize the selected ontology artifacts while preserving explicit distinctions and epistemic limits.",
  );
  const [outline, setOutline] = useState("");
  const [scope, setScope] = useState("recommended_high_specificity_alternation");
  const [categories, setCategories] = useState<string[]>([
    "system_names_and_operators",
    "register_architecture",
    "epistemology_evidence_and_guardrails",
  ]);
  const [sourcePostures, setSourcePostures] = useState<SourcePosture[]>([]);
  const [modalityPolarities, setModalityPolarities] = useState<ModalityPolarity[]>([]);
  const [draft, setDraft] = useState<MockSynthesis | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const synthesisRequestKey = useRef(globalThis.crypto.randomUUID());

  useEffect(() => {
    api<MockStoreSnapshot>("/api/state")
      .then((snapshot) => {
        const selectedSnapshot = withStoredSourceSelection(snapshot);
        setState(selectedSnapshot);
        setDraft(
          (current) =>
            current ??
            selectedSnapshot.syntheses.find((synthesis) =>
              ["queued", "running", "awaiting_approval", "approved"].includes(synthesis.status),
            ) ??
            null,
        );
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load synthesis state.");
      });
  }, []);

  useEffect(() => {
    if (!draft || state?.mode !== "live" || !["queued", "running"].includes(draft.status)) {
      return;
    }
    const timer = window.setInterval(() => {
      void api<MockStoreSnapshot>("/api/state").then((snapshot) => {
        const selectedSnapshot = withStoredSourceSelection(snapshot);
        setState(selectedSnapshot);
        const updated = selectedSnapshot.syntheses.find((synthesis) => synthesis.id === draft.id);
        if (updated) {
          setDraft({
            ...updated,
            sourceIds: updated.sourceIds.length > 0 ? updated.sourceIds : draft.sourceIds,
          });
        }
      });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [draft, state?.mode]);

  async function createDraft(): Promise<void> {
    setBusy("draft");
    setError("");
    try {
      const result = await api<MockSynthesis>("/api/synthesis", {
        method: "POST",
        headers: { "x-idempotency-key": synthesisRequestKey.current },
        body: JSON.stringify({
          recipe,
          ...(recipe === "custom_synthesis" ? { artifactKind, title: artifactTitle } : {}),
          coverageMode,
          goal,
          outline,
          regexScope: scope,
          categories,
          sourcePostures,
          modalityPolarities,
          documentIds: selected.map((document) => document.id),
        }),
      });
      setDraft(result);
      synthesisRequestKey.current = globalThis.crypto.randomUUID();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Draft generation failed.");
    } finally {
      setBusy("");
    }
  }

  async function approve(): Promise<void> {
    if (!draft) return;
    setBusy("approve");
    setError("");
    try {
      const result = await api<MockSynthesis>(`/api/synthesis/${draft.id}/approve`, {
        method: "POST",
      });
      setDraft({ ...result, sourceIds: draft.sourceIds, citations: draft.citations });
      const snapshot = await api<MockStoreSnapshot>("/api/state");
      setState(withStoredSourceSelection(snapshot));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Approval failed.");
    } finally {
      setBusy("");
    }
  }

  async function saveApproved(): Promise<void> {
    if (!draft) return;
    setBusy("save");
    setError("");
    try {
      const result = await api<MockSynthesis>(`/api/synthesis/${draft.id}/save`, {
        method: "POST",
      });
      setDraft(result);
      const snapshot = await api<MockStoreSnapshot>("/api/state");
      setState(withStoredSourceSelection(snapshot));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Dropbox save failed.");
    } finally {
      setBusy("");
    }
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
    setDraft(null);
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
    setDraft(null);
  }

  function toggleCategory(category: string): void {
    setCategories((current) =>
      current.includes(category)
        ? current.filter((value) => value !== category)
        : [...current, category],
    );
  }

  const selected = state?.documents.filter((document) => document.selected) ?? [];
  const phase7 = draft?.provenance.phase7 as
    | {
        corpus17BindingSha256?: string;
        readingPlanSha256?: string;
        evidencePacketSha256?: string;
        evidenceContentFingerprint?: string;
        methodTrace?: {
          relationIds?: string[];
          hyperedgeIds?: string[];
          recursionIds?: string[];
          validationIssueCodes?: string[];
        };
      }
    | undefined;

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Approval-gated artifact pipeline</p>
          <h1>Artifact Studio</h1>
          <p>
            Generate a source-grounded Corpus‑17 artifact, inspect the frozen method and evidence,
            approve the draft, then separately authorize its contained Dropbox save.
          </p>
        </div>
        <div className="grid" style={{ justifyItems: "end", gap: 8 }}>
          <div className="pill">{state?.runtime.executionMode ?? "Loading runtime…"}</div>
          <div className="pill">Output: {state?.outputRoot ?? "not configured"}</div>
        </div>
      </div>

      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}
      {recipe === "custom_synthesis" && state?.runtime.corpusArtifactEnabled === false ? (
        <div className="notice warning" role="status" style={{ marginBottom: 18 }}>
          Corpus Artifact is disabled by the workspace runtime selector. Re-enable Phase 7 in
          Settings before starting a governed artifact run.
        </div>
      ) : null}

      <div className="synthesis-layout">
        <div className="grid">
          <section className="card card-pad">
            <p className="eyebrow">01 · Corpus Artifact</p>
            <h2>Choose an artifact profile</h2>
            <div className="recipe-grid">
              {artifactProfiles.map((item) => (
                <button
                  className="recipe"
                  type="button"
                  key={item.id}
                  aria-pressed={recipe === "custom_synthesis" && artifactKind === item.id}
                  onClick={() => {
                    setRecipe("custom_synthesis");
                    setArtifactKind(item.id);
                    setDraft(null);
                  }}
                >
                  <strong>{item.title}</strong>
                  <small>{item.description}</small>
                </button>
              ))}
            </div>
            <details style={{ marginTop: 14 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                Legacy synthesis recipes
              </summary>
              <div className="recipe-grid" style={{ marginTop: 12 }}>
                {recipes
                  .filter((item) => item.id !== "custom_synthesis")
                  .map((item) => (
                    <button
                      className="recipe"
                      type="button"
                      key={item.id}
                      aria-pressed={recipe === item.id}
                      onClick={() => {
                        setRecipe(item.id);
                        setDraft(null);
                      }}
                    >
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </button>
                  ))}
              </div>
            </details>
          </section>

          <section className="card card-pad">
            <p className="eyebrow">02 · Intent</p>
            {recipe === "custom_synthesis" ? (
              <div className="grid two" style={{ marginBottom: 16 }}>
                <div className="field">
                  <label htmlFor="artifact-title">Artifact title</label>
                  <input
                    className="input"
                    id="artifact-title"
                    value={artifactTitle}
                    maxLength={500}
                    onChange={(event) => setArtifactTitle(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="coverage-mode">Coverage mode</label>
                  <select
                    className="select"
                    id="coverage-mode"
                    value={coverageMode}
                    onChange={(event) => setCoverageMode(event.target.value as CoverageMode)}
                  >
                    <option value="focused">Focused — bounded evidence for the request</option>
                    <option value="exhaustive">Exhaustive — assess all 17 identities</option>
                  </select>
                </div>
              </div>
            ) : null}
            <div className="grid two">
              <div className="field">
                <label htmlFor="synthesis-goal">Synthesis goal</label>
                <textarea
                  className="textarea"
                  id="synthesis-goal"
                  value={goal}
                  onChange={(event) => setGoal(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="synthesis-outline">Optional outline</label>
                <textarea
                  className="textarea"
                  id="synthesis-outline"
                  value={outline}
                  onChange={(event) => setOutline(event.target.value)}
                />
              </div>
            </div>
          </section>

          {draft ? (
            <section className="card" aria-labelledby="draft-title">
              <div className="card-pad" style={{ borderBottom: "1px solid var(--line)" }}>
                <div className="toolbar">
                  <div>
                    <p className="eyebrow">03 · Preview</p>
                    <h2 id="draft-title" style={{ marginBottom: 4 }}>
                      Citation-validated draft
                    </h2>
                    <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
                      Frozen run {draft.id} · {draft.sourceIds.length} exact revisions
                    </p>
                  </div>
                  <span className="state">
                    {draft.status === "completed"
                      ? "Written with provenance"
                      : draft.status === "approved"
                        ? "Owner approved · save pending"
                        : draft.status === "awaiting_approval"
                          ? "Citation validation passed"
                          : draft.status === "failed"
                            ? "Generation failed"
                            : "Generating draft"}
                  </span>
                </div>
              </div>
              <article className="preview">
                <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                  {draft.markdown}
                </ReactMarkdown>
              </article>
              <div className="card-pad" style={{ borderTop: "1px solid var(--line)" }}>
                {draft.status === "completed" ? (
                  <div className="notice" aria-live="polite">
                    Saved <strong>{draft.artifactPath}</strong> at Dropbox rev{" "}
                    {draft.artifactRevision}, with adjacent manifest{" "}
                    <strong>{draft.manifestPath}</strong>.
                  </div>
                ) : draft.status === "awaiting_approval" ? (
                  <div className="toolbar">
                    <p className="muted" style={{ fontSize: 12, marginBottom: 0, maxWidth: 560 }}>
                      Approval freezes this exact preview and records the owner identity. It does
                      not write to Dropbox; the model has no Dropbox write tool.
                    </p>
                    <button
                      className="button"
                      type="button"
                      onClick={approve}
                      disabled={busy === "approve"}
                    >
                      {busy === "approve" ? "Recording approval…" : "Approve frozen draft"}
                    </button>
                  </div>
                ) : draft.status === "approved" ? (
                  <div className="toolbar">
                    <p className="muted" style={{ fontSize: 12, marginBottom: 0, maxWidth: 560 }}>
                      This exact draft is approved. Saving creates one Markdown artifact and its
                      adjacent provenance manifest under the configured Dropbox output root.
                    </p>
                    <button
                      className="button"
                      type="button"
                      onClick={saveApproved}
                      disabled={busy === "save"}
                    >
                      {busy === "save" ? "Saving and verifying…" : "Save approved artifact"}
                    </button>
                  </div>
                ) : (
                  <div
                    className={`notice ${draft.status === "failed" ? "warning" : ""}`}
                    aria-live="polite"
                  >
                    {draft.status === "failed"
                      ? "The durable synthesis run failed. Inspect Runs for the recoverable error."
                      : "The worker is retrieving, planning, and validating this draft. Approval remains disabled until the frozen preview is ready."}
                  </div>
                )}
              </div>
            </section>
          ) : null}
        </div>

        <aside className="grid" aria-label="Synthesis scope and provenance">
          <section className="card card-pad">
            <p className="eyebrow">Frozen source set</p>
            <h2>{selected.length} exact revisions</h2>
            {!draft && state?.runtime.corpus17BindingSha256 ? (
              <button
                className="button secondary"
                type="button"
                style={{ marginBottom: 12 }}
                onClick={selectCorpus17}
              >
                Select active audited C01–C18 set
              </button>
            ) : null}
            <div className="trace-list">
              {selected.map((document) => (
                <div className="trace-item" key={document.id}>
                  <strong>
                    {document.corpus17Id ? `${document.corpus17Id} · ` : ""}
                    {document.name}
                  </strong>
                  <span>rev {document.revision}</span>
                  {!draft ? (
                    <button
                      className="button secondary"
                      style={{ marginTop: 9, minHeight: 30, padding: "5px 9px" }}
                      type="button"
                      onClick={() => void removeSource(document.id)}
                    >
                      Remove source
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </section>

          <section className="card card-pad">
            <p className="eyebrow">Retrieval settings</p>
            <div className="field" style={{ marginBottom: 12 }}>
              <label htmlFor="synthesis-scope">Regex scope</label>
              <select
                className="select"
                id="synthesis-scope"
                value={scope}
                disabled={Boolean(draft)}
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
            <details>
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
                      disabled={Boolean(draft)}
                      checked={categories.includes(category)}
                      onChange={() => toggleCategory(category)}
                    />
                    <span>{category.replaceAll("_", " ")}</span>
                  </label>
                ))}
              </div>
              {!draft ? (
                <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => setCategories([...categoryNames])}
                  >
                    Activate all 14
                  </button>
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() =>
                      setCategories([
                        "system_names_and_operators",
                        "register_architecture",
                        "epistemology_evidence_and_guardrails",
                      ])
                    }
                  >
                    Restore focused set
                  </button>
                </div>
              ) : null}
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
                      disabled={Boolean(draft)}
                      checked={sourcePostures.includes(posture)}
                      onChange={() =>
                        setSourcePostures((current) =>
                          current.includes(posture)
                            ? current.filter((value) => value !== posture)
                            : [...current, posture],
                        )
                      }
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
                      disabled={Boolean(draft)}
                      checked={modalityPolarities.includes(modality)}
                      onChange={() =>
                        setModalityPolarities((current) =>
                          current.includes(modality)
                            ? current.filter((value) => value !== modality)
                            : [...current, modality],
                        )
                      }
                    />
                    <span>{modality.replaceAll("_", " ")}</span>
                  </label>
                ))}
              </div>
            </details>
          </section>

          {draft ? (
            <section className="card card-pad">
              <p className="eyebrow">Provenance inspector</p>
              <h2>Reconstructable run</h2>
              <div className="trace-list" style={{ marginBottom: 14 }}>
                <div className="trace-item">
                  <strong>Exact / metadata</strong>
                  <span>
                    {draft.sourceIds.length} selected document IDs applied before retrieval
                  </span>
                </div>
                <div className="trace-item">
                  <strong>Regex ontology</strong>
                  <span>
                    {scope} · four-layer runtime {state?.runtime.ontologyRuntimeSha256 ?? "pending"}
                  </span>
                </div>
                {draft.artifactKind ? (
                  <div className="trace-item">
                    <strong>Reading protocol</strong>
                    <span>
                      {state?.runtime.readingProtocol?.id} ·{" "}
                      {state?.runtime.readingProtocol?.version}
                    </span>
                  </div>
                ) : null}
                {phase7 ? (
                  <>
                    <div className="trace-item">
                      <strong>Frozen evidence identities</strong>
                      <span>
                        binding {phase7.corpus17BindingSha256 ?? "pending"} · plan{" "}
                        {phase7.readingPlanSha256 ?? "pending"} · packet{" "}
                        {phase7.evidencePacketSha256 ?? "pending"}
                      </span>
                    </div>
                    <div className="trace-item">
                      <strong>Relations</strong>
                      <span>{phase7.methodTrace?.relationIds?.join(", ") || "None retained"}</span>
                    </div>
                    <div className="trace-item">
                      <strong>Hyperedges</strong>
                      <span>{phase7.methodTrace?.hyperedgeIds?.join(", ") || "None retained"}</span>
                    </div>
                    <div className="trace-item">
                      <strong>Recursions</strong>
                      <span>{phase7.methodTrace?.recursionIds?.join(", ") || "None retained"}</span>
                    </div>
                    <div className="trace-item">
                      <strong>Validation</strong>
                      <span>
                        {phase7.methodTrace?.validationIssueCodes?.length
                          ? phase7.methodTrace.validationIssueCodes.join(", ")
                          : "Passed with zero issue codes"}
                      </span>
                    </div>
                  </>
                ) : null}
                <div className="trace-item">
                  <strong>Semantic / hybrid</strong>
                  <span>
                    {state?.mode === "live"
                      ? `${draft.citations.length} persisted revision-backed citations from bounded file_search evidence`
                      : "Bounded mock passages mapped to revision-backed citations"}
                  </span>
                </div>
              </div>
              <details>
                <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                  Inspect provenance manifest
                </summary>
                <pre className="source-excerpt" style={{ marginTop: 12, overflowX: "auto" }}>
                  {JSON.stringify(draft.provenance, null, 2)}
                </pre>
              </details>
            </section>
          ) : (
            <button
              className="button"
              type="button"
              onClick={createDraft}
              disabled={
                busy === "draft" ||
                selected.length === 0 ||
                !state?.outputRoot ||
                (recipe === "custom_synthesis" && !state?.runtime.corpusArtifactEnabled) ||
                (recipe === "custom_synthesis" &&
                  state?.mode === "live" &&
                  selected.filter((document) => document.corpus17Id).length !==
                    AUDITED_CORPUS_SOURCE_COUNT)
              }
            >
              {busy === "draft" ? "Planning and validating draft…" : "Generate Corpus Artifact"}
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
