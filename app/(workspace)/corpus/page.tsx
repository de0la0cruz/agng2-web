"use client";

import { useEffect, useMemo, useState } from "react";

import { api, persistSourceSelection, withStoredSourceSelection } from "../../../lib/client-api";
import type { MockDocument, MockStoreSnapshot } from "../../../lib/mock-store";

const exactDatabaseName = "Phenomenological_Differential_Topologics_Regex_Database.json";

interface RegexMatchView {
  id: string;
  canonicalTerm: string;
  surfaceForm: string;
  relationship: string;
  category: string;
  scope: string;
  context: string;
  locator: Record<string, unknown>;
  origin?: string;
  stableConceptId?: string | null;
  matchRanking?: string | null;
  componentId?: string | null;
  componentVersion?: string | null;
  componentSha256?: string | null;
  conceptProvenance?: unknown[];
  historicalSenses?: {
    stableSenseId: string;
    definition: string;
    sourceId: string | null;
    locator: unknown;
    sourcePostures: string[];
    grammaticalPolarity: string;
    referentStatus: string;
    authorityRank: string;
    scale: string;
    voiceProvenance: string;
    reviewState: string;
  }[];
  graphRelations?: {
    stableRelationId: string;
    sourceRef: string;
    predicate: string;
    targetRef: string;
    negative: boolean;
    runtimeExpandable: boolean;
    guardrail: string | null;
    locators: unknown[];
    reviewState: string;
  }[];
  graphHyperedges?: {
    stableHyperedgeId: string;
    predicate: string;
    endpointRefs: unknown[];
    rawClause: string | null;
    locators: unknown[];
    runtimeExpandable: boolean;
    guardrail: string | null;
    reviewState: string;
  }[];
  recursionMemberships?: {
    stableRecursionId: string;
    architectureKey: string;
    sequence: unknown[];
    locators: unknown[];
    guardrail: string | null;
  }[];
}

export default function CorpusPage() {
  const [state, setState] = useState<MockStoreSnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [exactName, setExactName] = useState("");
  const [pathPrefix, setPathPrefix] = useState("");
  const [extension, setExtension] = useState("");
  const [modifiedAfter, setModifiedAfter] = useState("");
  const [modifiedBefore, setModifiedBefore] = useState("");
  const [dropboxFileId, setDropboxFileId] = useState("");
  const [results, setResults] = useState<MockDocument[]>([]);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [sourceRoots, setSourceRoots] = useState<string[]>(["/AGNG Sources"]);
  const [outputRoot, setOutputRoot] = useState("/AGNG Output");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [inspected, setInspected] = useState<MockDocument | null>(null);
  const [folders, setFolders] = useState<{ id: string; path: string; readOnly: boolean }[]>([]);
  const [regexMatches, setRegexMatches] = useState<RegexMatchView[]>([]);

  useEffect(() => {
    void api<MockStoreSnapshot>("/api/state")
      .then((snapshot) => {
        const selectedSnapshot = withStoredSourceSelection(snapshot);
        setState(selectedSnapshot);
        setResults(selectedSnapshot.documents);
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Unable to load corpus state.");
      });
  }, []);

  useEffect(() => {
    const syncing =
      state?.mode === "live" &&
      state.runs.some(
        (run) => run.kind === "sync" && (run.status === "queued" || run.status === "running"),
      );
    if (!syncing) return;
    const timer = window.setInterval(() => {
      void api<MockStoreSnapshot>("/api/state").then((snapshot) => {
        const selectedSnapshot = withStoredSourceSelection(snapshot);
        setState(selectedSnapshot);
        setResults(selectedSnapshot.documents);
      });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [state]);

  async function action(name: string, operation: () => Promise<MockStoreSnapshot>): Promise<void> {
    setBusy(name);
    setError("");
    try {
      const snapshot = await operation();
      const selectedSnapshot = withStoredSourceSelection(snapshot);
      setState(selectedSnapshot);
      setResults(selectedSnapshot.documents);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Action failed.");
    } finally {
      setBusy("");
    }
  }

  async function search(): Promise<void> {
    setBusy("search");
    setError("");
    try {
      const parameters = new URLSearchParams({ query });
      if (exactName.trim()) parameters.set("exactName", exactName.trim());
      if (pathPrefix.trim()) parameters.set("pathPrefix", pathPrefix.trim());
      if (extension) parameters.set("extension", extension);
      if (modifiedAfter) parameters.set("modifiedAfter", new Date(modifiedAfter).toISOString());
      if (modifiedBefore) parameters.set("modifiedBefore", new Date(modifiedBefore).toISOString());
      if (dropboxFileId.trim()) parameters.set("dropboxFileId", dropboxFileId.trim());
      const response = await api<{ documents: MockDocument[] }>(
        `/api/documents?${parameters.toString()}`,
      );
      setResults(response.documents);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Search failed.");
    } finally {
      setBusy("");
    }
  }

  function clearMetadataFilters(): void {
    setExactName("");
    setPathPrefix("");
    setExtension("");
    setModifiedAfter("");
    setModifiedBefore("");
    setDropboxFileId("");
  }

  async function browseFolders(): Promise<void> {
    setBusy("folders");
    setError("");
    try {
      const response = await api<{
        folders: { id: string; path: string; readOnly: boolean }[];
      }>("/api/dropbox/folders?path=%2F");
      setFolders(response.folders);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Folder browse failed.");
    } finally {
      setBusy("");
    }
  }

  async function inspectRegex(document: MockDocument): Promise<void> {
    setInspected(document);
    setRegexMatches([]);
    try {
      const response = await api<{ matches: RegexMatchView[] }>(
        `/api/documents/${encodeURIComponent(document.id)}/regex`,
      );
      setRegexMatches(response.matches);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Regex trace could not be loaded.");
    }
  }

  async function beginLiveDropboxOAuth(): Promise<void> {
    setBusy("connect");
    setError("");
    try {
      await api<{ ready: true }>("/api/dropbox/oauth/start");
      const transaction = await api<{ authorizationUrl: string; expiresAt: string }>(
        "/api/dropbox/oauth/start",
        { method: "POST" },
      );
      window.location.assign(transaction.authorizationUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Dropbox authorization could not start.");
      setBusy("");
    }
  }

  async function synchronizeCorpus(): Promise<MockStoreSnapshot> {
    const storageKey = "agng_pending_sync_idempotency_key";
    const storedKey = window.sessionStorage.getItem(storageKey);
    const requestKey =
      storedKey !== null && /^[A-Za-z0-9._-]{16,160}$/u.test(storedKey)
        ? storedKey
        : crypto.randomUUID();
    window.sessionStorage.setItem(storageKey, requestKey);
    const snapshot = await api<MockStoreSnapshot>("/api/sync", {
      method: "POST",
      headers: { "x-idempotency-key": requestKey },
    });
    window.sessionStorage.removeItem(storageKey);
    return snapshot;
  }

  async function toggleDocument(documentId: string): Promise<void> {
    if (!state) return;
    const selected = new Set(
      state.documents.filter((document) => document.selected).map((document) => document.id),
    );
    if (selected.has(documentId)) selected.delete(documentId);
    else selected.add(documentId);
    const documentIds = [...selected];
    await action("select", async () => {
      const snapshot = await api<MockStoreSnapshot>("/api/sources", {
        method: "PUT",
        body: JSON.stringify({ documentIds }),
      });
      if (snapshot.mode === "live") {
        persistSourceSelection(documentIds, snapshot.runtime.corpus17BindingSha256);
      }
      return snapshot;
    });
  }

  async function authorizeConfiguredFolders(): Promise<void> {
    if (!state) return;
    const roots = state.sourceRoots.map((root) => root.toLocaleLowerCase("en-US"));
    const documentIds = state.documents
      .filter(
        (document) =>
          document.status === "searchable" &&
          roots.some((root) => {
            const path = document.path.toLocaleLowerCase("en-US");
            return path === root || path.startsWith(`${root}/`);
          }),
      )
      .map((document) => document.id);
    await action("select", async () => {
      const snapshot = await api<MockStoreSnapshot>("/api/sources", {
        method: "PUT",
        body: JSON.stringify({ documentIds }),
      });
      if (snapshot.mode === "live") {
        persistSourceSelection(documentIds, snapshot.runtime.corpus17BindingSha256);
      }
      return snapshot;
    });
  }

  const searchableCount = useMemo(
    () => state?.documents.filter((document) => document.status === "searchable").length ?? 0,
    [state],
  );
  const discoveredCount = state?.documents.length ?? 0;
  const metadataFilterCount = [
    exactName,
    pathPrefix,
    extension,
    modifiedAfter,
    modifiedBefore,
    dropboxFileId,
  ].filter(Boolean).length;

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Dropbox source layer</p>
          <h1>Corpus</h1>
          <p>
            Connect, bound, synchronize, and inspect exact source revisions. Original Dropbox files
            remain read-only.
          </p>
        </div>
        <div className="pill">
          {searchableCount} searchable / {discoveredCount} discovered
        </div>
      </div>

      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}

      <div className="grid three" style={{ marginBottom: 24 }}>
        <section className="card card-pad">
          <p className="eyebrow">01 · Connection</p>
          <h2>{state?.connected ? "Dropbox connected" : "Connect Dropbox"}</h2>
          <p className="muted" style={{ fontSize: 13, minHeight: 58 }}>
            {state?.connected
              ? state.accountName
              : state?.mode === "live"
                ? "Authorize the server through Dropbox OAuth with PKCE."
                : "OAuth is replaced by a deterministic account in demo mode."}
          </p>
          <button
            className="button"
            type="button"
            disabled={Boolean(busy) || Boolean(state?.connected)}
            onClick={() => {
              if (state?.mode === "live") {
                void beginLiveDropboxOAuth();
                return;
              }
              void action("connect", () =>
                api<MockStoreSnapshot>("/api/dropbox/mock-connect", { method: "POST" }),
              );
            }}
          >
            {busy === "connect"
              ? "Connecting…"
              : state?.connected
                ? "Connected"
                : state?.mode === "live"
                  ? "Connect Dropbox"
                  : "Connect mock Dropbox"}
          </button>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">02 · Boundaries</p>
          <h2>Choose folders</h2>
          <div className="field" style={{ marginBottom: 10 }}>
            <label htmlFor="source-root">Source folders (comma-separated)</label>
            <input
              className="input"
              id="source-root"
              value={sourceRoots.join(", ")}
              onChange={(event) =>
                setSourceRoots(
                  event.target.value
                    .split(",")
                    .map((path) => path.trim())
                    .filter(Boolean),
                )
              }
            />
          </div>
          <div className="field" style={{ marginBottom: 12 }}>
            <label htmlFor="output-root">Output folder</label>
            <input
              className="input"
              id="output-root"
              value={outputRoot}
              onChange={(event) => setOutputRoot(event.target.value)}
            />
          </div>
          {state?.mode === "live" ? (
            <>
              <button
                className="button secondary"
                type="button"
                disabled={!state.connected || Boolean(busy)}
                onClick={() => void browseFolders()}
                style={{ marginBottom: 12 }}
              >
                {busy === "folders" ? "Loading folders…" : "Browse Dropbox folders"}
              </button>
              {folders.length > 0 ? (
                <div
                  className="trace-list"
                  style={{ maxHeight: 180, overflowY: "auto", marginBottom: 12 }}
                >
                  {folders.map((folder) => (
                    <div className="trace-item" key={folder.id}>
                      <strong>{folder.path}</strong>
                      <span>{folder.readOnly ? "Read-only" : "Writable"}</span>
                      <div style={{ display: "flex", gap: 6, marginTop: 7 }}>
                        <button
                          className="button secondary"
                          type="button"
                          onClick={() =>
                            setSourceRoots((current) =>
                              current.includes(folder.path) ? current : [...current, folder.path],
                            )
                          }
                        >
                          Add as source
                        </button>
                        <button
                          className="button secondary"
                          type="button"
                          disabled={folder.readOnly}
                          onClick={() => setOutputRoot(folder.path)}
                        >
                          Use as output
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          <label className="check" style={{ marginBottom: 13 }}>
            <input
              type="checkbox"
              checked={privacyAccepted}
              onChange={(event) => setPrivacyAccepted(event.target.checked)}
            />
            <span>
              I understand selected content is normalized and uploaded to the configured OpenAI
              project in live mode.
            </span>
          </label>
          <button
            className="button secondary"
            type="button"
            disabled={!state?.connected || !privacyAccepted || Boolean(busy)}
            onClick={() =>
              action("configure", () =>
                api<MockStoreSnapshot>("/api/corpus/configure", {
                  method: "POST",
                  body: JSON.stringify({
                    sourceRoots,
                    outputRoot,
                    privacyAccepted,
                  }),
                }),
              )
            }
          >
            {busy === "configure"
              ? "Saving…"
              : state?.privacyAccepted
                ? "Folders configured"
                : "Confirm boundaries"}
          </button>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">03 · Index</p>
          <h2>Synchronize</h2>
          <p className="muted" style={{ fontSize: 13, minHeight: 58 }}>
            Download once, normalize with locators, index ontology hits, and make the new revision
            searchable before retiring an old one.
          </p>
          <button
            className="button"
            type="button"
            disabled={!state?.privacyAccepted || Boolean(busy)}
            onClick={() => action("sync", synchronizeCorpus)}
          >
            {busy === "sync"
              ? "Queueing synchronization…"
              : discoveredCount > 0 && searchableCount === discoveredCount
                ? "Synchronize again"
                : state?.mode === "live"
                  ? "Synchronize source roots"
                  : "Synchronize 3 files"}
          </button>
        </section>
      </div>

      <section className="card">
        <div className="card-pad" style={{ borderBottom: "1px solid var(--line)" }}>
          <div className="toolbar">
            <div>
              <h2 style={{ marginBottom: 5 }}>Source revisions</h2>
              <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
                Duplicate names remain path-disambiguated. Selection is the authorization boundary.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flex: "1 1 440px", justifyContent: "flex-end" }}>
              <label className="sr-only" htmlFor="document-search">
                Search source files
              </label>
              <input
                className="input"
                id="document-search"
                style={{ maxWidth: 430 }}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void search();
                }}
              />
              <button
                className="button secondary"
                type="button"
                onClick={search}
                disabled={busy === "search"}
              >
                {busy === "search" ? "Searching…" : "Search"}
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={() => {
                  setQuery(exactDatabaseName);
                  void api<{ documents: MockDocument[] }>(
                    `/api/documents?query=${encodeURIComponent(exactDatabaseName)}`,
                  ).then((response) => setResults(response.documents));
                }}
              >
                Exact database
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={() => void authorizeConfiguredFolders()}
                disabled={busy === "select" || !state?.sourceRoots.length}
              >
                Authorize source folders
              </button>
            </div>
          </div>
          <details style={{ marginTop: 14 }}>
            <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
              Exact metadata filters ({metadataFilterCount})
            </summary>
            <div className="grid three" style={{ marginTop: 14 }}>
              <div className="field">
                <label htmlFor="exact-filename">Exact filename</label>
                <input
                  className="input"
                  id="exact-filename"
                  value={exactName}
                  onChange={(event) => setExactName(event.target.value)}
                  placeholder="File.md"
                />
              </div>
              <div className="field">
                <label htmlFor="path-prefix">Dropbox path prefix</label>
                <input
                  className="input"
                  id="path-prefix"
                  value={pathPrefix}
                  onChange={(event) => setPathPrefix(event.target.value)}
                  placeholder="/Folder/Subfolder"
                />
              </div>
              <div className="field">
                <label htmlFor="file-extension">Document type</label>
                <select
                  className="select"
                  id="file-extension"
                  value={extension}
                  onChange={(event) => setExtension(event.target.value)}
                >
                  <option value="">Any supported type</option>
                  <option value=".txt">TXT</option>
                  <option value=".md">Markdown (.md)</option>
                  <option value=".markdown">Markdown (.markdown)</option>
                  <option value=".json">JSON</option>
                  <option value=".csv">CSV</option>
                  <option value=".pdf">PDF</option>
                  <option value=".docx">DOCX</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="modified-after">Modified on or after</label>
                <input
                  className="input"
                  id="modified-after"
                  type="datetime-local"
                  value={modifiedAfter}
                  onChange={(event) => setModifiedAfter(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="modified-before">Modified on or before</label>
                <input
                  className="input"
                  id="modified-before"
                  type="datetime-local"
                  value={modifiedBefore}
                  onChange={(event) => setModifiedBefore(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="dropbox-file-id">Dropbox file identifier</label>
                <input
                  className="input"
                  id="dropbox-file-id"
                  value={dropboxFileId}
                  onChange={(event) => setDropboxFileId(event.target.value)}
                  placeholder="id:…"
                />
              </div>
            </div>
            <div className="toolbar" style={{ marginTop: 12, justifyContent: "flex-end" }}>
              <button
                className="button secondary"
                type="button"
                onClick={clearMetadataFilters}
                disabled={metadataFilterCount === 0}
              >
                Clear metadata filters
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={search}
                disabled={busy === "search"}
              >
                Apply metadata filters
              </button>
            </div>
          </details>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Authorized</th>
                <th scope="col">File and path</th>
                <th scope="col">Dropbox identity</th>
                <th scope="col">Parser / index</th>
                <th scope="col">Ontology hits</th>
                <th scope="col">Inspect</th>
              </tr>
            </thead>
            <tbody>
              {results.map((document) => (
                <tr key={document.id}>
                  <td>
                    <input
                      aria-label={`Authorize ${document.name}`}
                      type="checkbox"
                      checked={document.selected}
                      disabled={document.status !== "searchable"}
                      onChange={() => void toggleDocument(document.id)}
                    />
                  </td>
                  <td>
                    <div className="file-name">{document.name}</div>
                    <div className="file-path">{document.path}</div>
                  </td>
                  <td>
                    <div>{document.dropboxFileId}</div>
                    <div className="file-path">rev {document.revision}</div>
                  </td>
                  <td>
                    <span className={`state ${document.status === "pending" ? "stale" : ""}`}>
                      {document.status === "searchable" ? "Searchable" : "Awaiting sync"}
                    </span>
                  </td>
                  <td>{document.regexHits.toLocaleString()}</td>
                  <td>
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => void inspectRegex(document)}
                    >
                      Regex trace
                    </button>
                  </td>
                </tr>
              ))}
              {results.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted">
                    No deterministic file match. Search by exact name, partial name, path,
                    extension, or Dropbox file identifier.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {inspected ? (
        <>
          <button
            className="drawer-backdrop"
            type="button"
            aria-label="Close inspector"
            onClick={() => setInspected(null)}
          />
          <aside className="drawer" aria-labelledby="regex-inspector-title">
            <div className="toolbar" style={{ marginBottom: 24 }}>
              <div>
                <p className="eyebrow">Regex inspector</p>
                <h2 id="regex-inspector-title" style={{ marginBottom: 0 }}>
                  Canonical naming signals
                </h2>
              </div>
              <button className="button secondary" type="button" onClick={() => setInspected(null)}>
                Close
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12 }}>
              {inspected.path} · rev {inspected.revision}
            </p>
            <div className="trace-list">
              {regexMatches.map((match) => (
                <div className="trace-item" key={match.id}>
                  <strong>{match.canonicalTerm}</strong>
                  <span>
                    Surface “{match.surfaceForm}” · {match.relationship} · {match.category} ·{" "}
                    {match.scope}
                  </span>
                  <span>{match.context}</span>
                  <span>Locator {JSON.stringify(match.locator)}</span>
                  <span>
                    Origin {match.origin ?? "corpus_database"}
                    {match.stableConceptId ? ` · concept ${match.stableConceptId}` : ""}
                    {match.matchRanking ? ` · rank ${match.matchRanking}` : ""}
                  </span>
                  {match.componentId ? (
                    <span style={{ overflowWrap: "anywhere" }}>
                      Component {match.componentId}@{match.componentVersion ?? "unknown"} · SHA-256{" "}
                      {match.componentSha256 ?? "unavailable"}
                    </span>
                  ) : null}
                  {match.conceptProvenance?.length ? (
                    <span>Provenance {JSON.stringify(match.conceptProvenance)}</span>
                  ) : null}
                  {match.historicalSenses?.map((sense) => (
                    <span key={sense.stableSenseId}>
                      Sense {sense.stableSenseId} · {sense.definition} · source{" "}
                      {sense.sourceId ?? "audit"} {JSON.stringify(sense.locator)} · posture{" "}
                      {sense.sourcePostures.join(", ")} · polarity {sense.grammaticalPolarity} ·
                      referent {sense.referentStatus} · authority {sense.authorityRank} · scale{" "}
                      {sense.scale} · voice {sense.voiceProvenance} · review {sense.reviewState}
                    </span>
                  ))}
                  {match.graphRelations?.map((relation) => (
                    <span key={relation.stableRelationId}>
                      {relation.negative ? "Blocked/non-collapse relation" : "Typed relation"}:{" "}
                      {relation.sourceRef} {relation.predicate.replaceAll("_", " ")}{" "}
                      {relation.targetRef} · locators {JSON.stringify(relation.locators)}
                      {relation.guardrail ? ` · ${relation.guardrail}` : ""}
                    </span>
                  ))}
                  {match.graphHyperedges?.map((edge) => (
                    <span key={edge.stableHyperedgeId}>
                      Atomic hyperedge {edge.predicate.replaceAll("_", " ")} · endpoints{" "}
                      {JSON.stringify(edge.endpointRefs)} · locators {JSON.stringify(edge.locators)}
                      {edge.guardrail ? ` · ${edge.guardrail}` : ""}
                    </span>
                  ))}
                  {match.recursionMemberships?.map((recursion) => (
                    <span key={recursion.stableRecursionId}>
                      Recursion {recursion.architectureKey} · sequence{" "}
                      {JSON.stringify(recursion.sequence)} · locators{" "}
                      {JSON.stringify(recursion.locators)}
                      {recursion.guardrail ? ` · ${recursion.guardrail}` : ""}
                    </span>
                  ))}
                </div>
              ))}
              {regexMatches.length === 0 ? (
                <div className="trace-item">
                  <strong>No stored matches</strong>
                  <span>This revision has no hits in the inspected result window.</span>
                </div>
              ) : null}
            </div>
            <div className="notice" style={{ marginTop: 18 }}>
              A regex hit records lexical occurrence only; it is not source endorsement or factual
              proof.
            </div>
          </aside>
        </>
      ) : null}
    </div>
  );
}
