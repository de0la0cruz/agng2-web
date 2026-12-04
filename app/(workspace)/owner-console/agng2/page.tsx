"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import {
  AGNG2_OWNER_CONSOLE_QUERY,
  generationToMarkdown,
  type OwnerConsoleGeneration,
  type OwnerConsoleSource,
} from "../../../../lib/agng2-owner-console-definition";
import { api } from "../../../../lib/client-api";

interface ConsoleDefinition {
  consoleKey: string;
  defaultQuery: string;
  topics: readonly { id: string; title: string; focus: string }[];
  sources: readonly OwnerConsoleSource[];
  sourceCatalogSha256: string;
  providerRotation: {
    lastProvider: "openai" | "claude" | "xai";
    lastRunIndex: number;
    nextProvider: "openai" | "claude" | "xai";
    nextRunIndex: number;
  };
  latest: OwnerConsoleGeneration | null;
}

const providerNames = {
  openai: "OpenAI Codex",
  claude: "Anthropic Claude",
  xai: "xAI Grok",
} as const;

function createRequestKey(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const entropy = new Uint32Array(4);
  globalThis.crypto.getRandomValues(entropy);
  return `agng2-${Date.now().toString(36)}-${[...entropy]
    .map((value) => value.toString(16).padStart(8, "0"))
    .join("")}`;
}

export default function Agng2OwnerConsolePage() {
  const [definition, setDefinition] = useState<ConsoleDefinition | null>(null);
  const [query, setQuery] = useState(AGNG2_OWNER_CONSOLE_QUERY);
  const [generation, setGeneration] = useState<OwnerConsoleGeneration | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestKey = useRef(createRequestKey());

  useEffect(() => {
    api<ConsoleDefinition>("/api/owner-console/agng2")
      .then((value) => {
        setDefinition(value);
        setQuery(value.defaultQuery);
        setGeneration(value.latest);
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load the owner console.");
      });
  }, []);

  const groupedSources = useMemo(() => {
    const groups = new Map<string, OwnerConsoleSource[]>();
    for (const source of definition?.sources ?? []) {
      const group = groups.get(source.tradition) ?? [];
      group.push(source);
      groups.set(source.tradition, group);
    }
    return [...groups.entries()];
  }, [definition]);

  async function play(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      const value = await api<OwnerConsoleGeneration>("/api/owner-console/agng2", {
        method: "POST",
        headers: { "x-idempotency-key": requestKey.current },
        body: JSON.stringify({ query }),
      });
      setGeneration(value);
      requestKey.current = createRequestKey();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "AGNG2 play failed safely.");
    } finally {
      setBusy(false);
    }
  }

  function download(format: "json" | "markdown"): void {
    if (!generation) return;
    const body =
      format === "json"
        ? `${JSON.stringify(generation, null, 2)}\n`
        : `${generationToMarkdown(generation)}\n`;
    const blob = new Blob([body], {
      type: format === "json" ? "application/json" : "text/markdown",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${generation.runId}.${format === "json" ? "json" : "md"}`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page owner-console-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Private owner console · AGNG2 play</p>
          <h1>Who am I?</h1>
          <p>
            Twenty-one source-linked essays on relation, marriage, household economy, politics,
            freedom, responsibility, love, and the irreducible Other.
          </p>
        </div>
        <div className="owner-console-status" aria-label="Generation status">
          <span>Owner review</span>
          <strong>Not canonical · Not GREEN/LIVE</strong>
        </div>
      </div>

      {error ? <div className="error-banner">{error}</div> : null}

      <section className="owner-console-hero card">
        <div>
          <p className="eyebrow">Bounded query</p>
          <label htmlFor="agng2-query">Ask AGNG2</label>
          <textarea
            id="agng2-query"
            value={query}
            maxLength={500}
            rows={3}
            onChange={(event) => setQuery(event.target.value)}
          />
          <p className="owner-console-note">
            One provider response per play, following Codex → Claude → Grok. The browser receives no
            API key. Downloading is explicit.
          </p>
        </div>
        <div className="owner-console-actions">
          <button
            className="button primary"
            type="button"
            disabled={busy || definition?.providerRotation.nextProvider === "claude"}
            onClick={() => void play()}
          >
            {busy ? "Playing AGNG2…" : "Play 21 essays"}
          </button>
          <span>
            Next: {definition ? providerNames[definition.providerRotation.nextProvider] : "loading"}
          </span>
          <span>{definition?.sources.length ?? 0} bounded sources</span>
          <span>{definition?.sourceCatalogSha256.slice(0, 12) ?? "loading"}… catalog</span>
        </div>
      </section>

      <div className="owner-console-layout">
        <aside className="card owner-console-index">
          <p className="eyebrow">Essay key</p>
          <ol>
            {(definition?.topics ?? []).map((topic) => (
              <li key={topic.id}>
                <a href={`#essay-${topic.id}`}>
                  <span>{topic.id}</span>
                  {topic.title}
                </a>
              </li>
            ))}
          </ol>
        </aside>

        <main className="owner-console-reading">
          {generation ? (
            <>
              <article className="card owner-console-generation">
                <div className="owner-console-generation-head">
                  <div>
                    <p className="eyebrow">{generation.runId}</p>
                    <h2>{generation.title}</h2>
                    <p>{generation.subtitle}</p>
                  </div>
                  <div className="owner-console-downloads">
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => download("markdown")}
                    >
                      Download Markdown
                    </button>
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => download("json")}
                    >
                      Download JSON
                    </button>
                  </div>
                </div>
                <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                  {generation.opening}
                </ReactMarkdown>
                {generation.essays.map((essay) => (
                  <section className="owner-console-essay" id={`essay-${essay.id}`} key={essay.id}>
                    <p className="essay-number">Essay {essay.id}</p>
                    <h3>{essay.title}</h3>
                    <p className="essay-thesis">{essay.thesis}</p>
                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                      {essay.body}
                    </ReactMarkdown>
                    <div className="essay-evidence">
                      {essay.sourceIds.map((sourceId) => {
                        const source = definition?.sources.find((item) => item.id === sourceId);
                        return source ? (
                          <a href={source.url} key={sourceId} target="_blank" rel="noreferrer">
                            {sourceId} · {source.author}
                          </a>
                        ) : (
                          <span key={sourceId}>{sourceId}</span>
                        );
                      })}
                    </div>
                    <details>
                      <summary>Tensions retained</summary>
                      <ul>
                        {essay.tensions.map((tension) => (
                          <li key={tension}>{tension}</li>
                        ))}
                      </ul>
                    </details>
                  </section>
                ))}
                <section className="owner-console-closing">
                  <h3>Closing</h3>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                    {generation.closing}
                  </ReactMarkdown>
                  <h3>Method</h3>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                    {generation.methodologicalNote}
                  </ReactMarkdown>
                </section>
              </article>
            </>
          ) : (
            <div className="card card-pad">
              <p className="eyebrow">No saved run yet</p>
              <h2>Ready to play</h2>
              <p>Start the first source-bound OpenAI run with the button above.</p>
            </div>
          )}
        </main>
      </div>

      <section className="owner-console-library">
        <div className="page-heading">
          <div>
            <p className="eyebrow">Research shelf</p>
            <h2>Primary texts and navigation records</h2>
          </div>
        </div>
        {groupedSources.map(([tradition, sources]) => (
          <div className="source-tradition" key={tradition}>
            <h3>{tradition}</h3>
            <div className="grid three">
              {sources.map((source) => (
                <a
                  className="card source-card"
                  href={source.url}
                  key={source.id}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{source.id}</span>
                  <strong>{source.title}</strong>
                  <small>{source.author}</small>
                  <p>{source.focus}</p>
                </a>
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
