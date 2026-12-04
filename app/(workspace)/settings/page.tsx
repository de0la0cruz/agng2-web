"use client";

import { useEffect, useState } from "react";

import { AUDITED_CORPUS_SOURCE_COUNT } from "@agng/shared/runtime-identity";

import { api } from "../../../lib/client-api";
import type { MockStoreSnapshot } from "../../../lib/mock-store";

interface LiveDisconnectResult {
  disconnected: true;
  deleted: boolean;
  cleanupRequired: boolean;
  cleanupQueued: boolean;
}

interface Corpus17Preflight {
  sourceRoot: string;
  expectedCount: typeof AUDITED_CORPUS_SOURCE_COUNT;
  matchedCount: number;
  ready: boolean;
  missing: string[];
  ambiguous: string[];
  unexpectedDirectFiles: { id: string; path: string; bytes: number }[];
  ledger: {
    corpusId: string;
    expectedFilename: string;
    path?: string;
    providerRevision?: string;
    inclusion: "include" | "missing" | "ambiguous";
  }[];
  activeBoundaryProfile?: string;
  bindingSha256?: string;
  protocol: { id: string; version: string; sha256: string };
  ontology: { runtimeSha256: string };
}

export default function SettingsPage() {
  const [state, setState] = useState<MockStoreSnapshot | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preflight, setPreflight] = useState<Corpus17Preflight | null>(null);
  const [corpusBusy, setCorpusBusy] = useState<"inspect" | "activate" | "">("");
  const [runtimeBusy, setRuntimeBusy] = useState(false);

  useEffect(() => {
    api<MockStoreSnapshot>("/api/state")
      .then(setState)
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load settings.");
      });
  }, []);

  async function inspectCorpus17(): Promise<void> {
    setCorpusBusy("inspect");
    setError("");
    try {
      setPreflight(await api<Corpus17Preflight>("/api/corpus18/preflight"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Corpus-18 inspection failed.");
    } finally {
      setCorpusBusy("");
    }
  }

  async function activateCorpus17(): Promise<void> {
    setCorpusBusy("activate");
    setError("");
    try {
      const result = await api<Corpus17Preflight>("/api/corpus18/preflight", {
        method: "POST",
        body: JSON.stringify({ sourceRoot: "/Corpus/Input" }),
      });
      setPreflight(result);
      setState(await api<MockStoreSnapshot>("/api/state"));
      setMessage("The exact audited C01–C18 provider identity set is now the active boundary.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Corpus-18 activation failed.");
    } finally {
      setCorpusBusy("");
    }
  }

  async function disconnect(deleteData: boolean): Promise<void> {
    setMessage("");
    setError("");
    try {
      if (state?.mode === "live") {
        const result = await api<LiveDisconnectResult>("/api/dropbox/disconnect", {
          method: "POST",
          body: JSON.stringify({ deleteData }),
        });
        setState(await api<MockStoreSnapshot>("/api/state"));
        setMessage(
          !deleteData
            ? "Dropbox access revoked; local metadata is retained as stale until deletion."
            : result.deleted
              ? "Dropbox access revoked and integration data deleted. User-owned Dropbox outputs were retained."
              : result.cleanupQueued
                ? "Dropbox access revoked. Hosted and local integration-data deletion is queued; user-owned Dropbox outputs are retained."
                : "Dropbox access revoked. Integration-data deletion still requires cleanup.",
        );
      } else if (state?.mode === "mock") {
        const next = await api<MockStoreSnapshot>("/api/dropbox/disconnect", {
          method: "POST",
          body: JSON.stringify({ deleteData }),
        });
        setState(next);
        setMessage(
          deleteData
            ? "Connection, local mock metadata, runs, and artifacts deleted."
            : "Dropbox access revoked; local mock metadata retained as stale until deletion.",
        );
      } else {
        throw new Error("Settings are still loading.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Disconnect failed.");
    }
  }

  async function updatePhase7Runtime(enabled: boolean): Promise<void> {
    setRuntimeBusy(true);
    setMessage("");
    setError("");
    try {
      setState(
        await api<MockStoreSnapshot>("/api/runtime", {
          method: "POST",
          body: JSON.stringify({ enabled }),
        }),
      );
      setMessage(
        enabled
          ? "Phase 7 is enabled; an existing audited C01–C18 root is resumed."
          : "Phase 7 is inert; its reading protocol and Corpus Artifact recipe are disabled and its audited root is paused.",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not update Phase 7 runtime state.",
      );
    } finally {
      setRuntimeBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Trust, retention, and configuration</p>
          <h1>Settings</h1>
          <p>
            Review service boundaries, output containment, retrieval tuning, privacy, disconnect,
            and complete deletion.
          </p>
        </div>
        <div className="pill">
          {state?.mode === "live" ? "Live external services" : "Deterministic mock mode"}
        </div>
      </div>

      {message ? (
        <div className="notice" aria-live="polite" style={{ marginBottom: 18 }}>
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}

      <div className="grid two">
        <section className="card card-pad">
          <p className="eyebrow">Runtime identity</p>
          <h2>{state?.runtime.executionMode ?? "Loading…"}</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Reading protocol</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.runtime.readingProtocol
                ? `${state.runtime.readingProtocol.id} ${state.runtime.readingProtocol.version}`
                : "Not provisioned"}
            </dd>
            <dt className="label">Protocol checksum</dt>
            <dd style={{ margin: "0 0 10px", overflowWrap: "anywhere" }}>
              {state?.runtime.readingProtocol?.sha256 ?? "Unavailable"}
            </dd>
            <dt className="label">Phase 7 selector</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.runtime.readingProtocol?.enabled && state.runtime.corpusArtifactEnabled
                ? "Enabled"
                : "Inert"}
            </dd>
            <dt className="label">Four-layer ontology runtime</dt>
            <dd style={{ margin: "0 0 10px", overflowWrap: "anywhere" }}>
              {state?.runtime.ontologyRuntimeSha256 ?? "Pending exact binding"}
            </dd>
            <dt className="label">Active Corpus-18 binding</dt>
            <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
              {state?.runtime.corpus17BindingSha256 ?? "Not materialized"}
            </dd>
          </dl>
          <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 12 }}>
            <button
              className="button secondary"
              type="button"
              disabled={runtimeBusy || !state?.runtime.readingProtocol?.enabled}
              onClick={() => void updatePhase7Runtime(false)}
            >
              {runtimeBusy ? "Updating…" : "Disable and pause Phase 7"}
            </button>
            <button
              className="button"
              type="button"
              disabled={
                runtimeBusy ||
                (state?.runtime.readingProtocol?.enabled === true &&
                  state.runtime.corpusArtifactEnabled === true)
              }
              onClick={() => void updatePhase7Runtime(true)}
            >
              {runtimeBusy ? "Updating…" : "Enable and resume Phase 7"}
            </button>
          </div>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Corpus-18 boundary</p>
          <h2>
            {preflight
              ? `${preflight.matchedCount}/${AUDITED_CORPUS_SOURCE_COUNT} metadata identities`
              : "Preflight ready"}
          </h2>
          <p className="muted" style={{ fontSize: 13 }}>
            Inspect Dropbox metadata without indexing. Activation records the immutable C01–C17
            ledger plus the owner-authorized NotGod v5.docx extension as C18.
          </p>
          <div className="toolbar" style={{ justifyContent: "flex-start" }}>
            <button
              className="button secondary"
              type="button"
              onClick={inspectCorpus17}
              disabled={corpusBusy !== "" || !state?.connected}
            >
              {corpusBusy === "inspect" ? "Inspecting…" : "Inspect /Corpus/Input"}
            </button>
            <button
              className="button"
              type="button"
              onClick={activateCorpus17}
              disabled={corpusBusy !== "" || !preflight?.ready}
            >
              {corpusBusy === "activate" ? "Activating…" : "Activate exact C01–C18 set"}
            </button>
          </div>
          {preflight ? (
            <div style={{ marginTop: 14 }}>
              <div className={`notice ${preflight.ready ? "" : "warning"}`}>
                {preflight.ready
                  ? "All 18 audited metadata identities are present and unique."
                  : `Activation is blocked: ${preflight.missing.length} missing and ${preflight.ambiguous.length} ambiguous.`}
              </div>
              {preflight.missing.length ? (
                <p style={{ fontSize: 12 }}>
                  <strong>Missing:</strong> {preflight.missing.join("; ")}
                </p>
              ) : null}
              {preflight.unexpectedDirectFiles.length ? (
                <details>
                  <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                    Direct files outside the exact C01–C18 contract (
                    {preflight.unexpectedDirectFiles.length})
                  </summary>
                  <ul style={{ fontSize: 12 }}>
                    {preflight.unexpectedDirectFiles.map((file) => (
                      <li key={file.id}>{file.path}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <details style={{ marginTop: 10 }}>
                <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                  Audited source ledger
                </summary>
                <ol style={{ fontSize: 12 }}>
                  {preflight.ledger.map((entry) => (
                    <li key={entry.corpusId}>
                      <strong>{entry.corpusId}</strong> · {entry.expectedFilename} ·{" "}
                      {entry.inclusion}
                    </li>
                  ))}
                </ol>
              </details>
            </div>
          ) : null}
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Dropbox</p>
          <h2>{state?.connected ? "Connected" : "Disconnected"}</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Account</dt>
            <dd style={{ margin: "0 0 10px" }}>{state?.accountName ?? "No active account"}</dd>
            <dt className="label">Source roots</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.sourceRoots.join(", ") || "Not configured"}
            </dd>
            <dt className="label">Contained output root</dt>
            <dd style={{ margin: 0 }}>{state?.outputRoot ?? "Not configured"}</dd>
          </dl>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">OpenAI retrieval</p>
          <h2>Typed deployment configuration</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Model</dt>
            <dd style={{ margin: "0 0 10px" }}>Configured by server-only OPENAI_MODEL</dd>
            <dt className="label">Default ontology scope</dt>
            <dd style={{ margin: "0 0 10px" }}>recommended_high_specificity_alternation</dd>
            <dt className="label">Semantic threshold</dt>
            <dd style={{ margin: 0 }}>0.15 relevance floor; no invented confidence display</dd>
          </dl>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Privacy notice</p>
          <h2>What leaves Dropbox</h2>
          <p className="muted" style={{ fontSize: 13, lineHeight: 1.7 }}>
            In live mode, only explicitly selected supported revisions are downloaded. The
            application extracts deterministic UTF-8 Markdown with locators and uploads that
            normalized representation to the configured OpenAI project’s isolated vector store.
            OAuth tokens are encrypted locally; paths and raw bodies are excluded from ordinary
            logs. Generated files are written only under the configured output root after explicit
            approval.
          </p>
          <div className="notice">
            Privacy acknowledgement: {state?.privacyAccepted ? "accepted" : "not yet accepted"}
          </div>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Retention</p>
          <h2>Hosted and local lifecycle</h2>
          <p className="muted" style={{ fontSize: 13, lineHeight: 1.7 }}>
            Active mappings switch only after a new vector-store file reaches a terminal processed
            state. Deletions tombstone local versions and remove hosted vector-store and file
            objects under the configured retention policy. Every output keeps its reconstruction
            manifest.
          </p>
          <p style={{ fontSize: 13, marginBottom: 0 }}>
            Mock artifacts currently retained: <strong>{state?.artifacts.length ?? 0}</strong>
          </p>
        </section>
      </div>

      <section className="card card-pad" style={{ marginTop: 18, borderColor: "#e5c5bd" }}>
        <p className="eyebrow">Sensitive operation</p>
        <h2>Disconnect or delete integration data</h2>
        <p className="muted" style={{ fontSize: 13 }}>
          Disconnect revokes Dropbox access. Full deletion also removes local tenant metadata,
          hosted vector-store mappings, run history, and mock output records.
        </p>
        <div className="toolbar" style={{ justifyContent: "flex-start" }}>
          <button
            className="button secondary"
            type="button"
            disabled={!state?.connected}
            onClick={() => void disconnect(false)}
          >
            Revoke connection
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={confirmDelete}
              onChange={(event) => setConfirmDelete(event.target.checked)}
            />
            <span>I understand deletion is irreversible.</span>
          </label>
          <button
            className="button danger"
            type="button"
            disabled={!confirmDelete || state === null}
            onClick={() => void disconnect(true)}
          >
            Delete integration data
          </button>
        </div>
      </section>
    </div>
  );
}
