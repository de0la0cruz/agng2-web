import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  StreamApiError,
  api,
  persistSourceSelection,
  streamApi,
  withStoredSourceSelection,
} from "./client-api";
import type { MockDocument, MockStoreSnapshot } from "./mock-store";

describe("client mutation security lifecycle", () => {
  const storage = new Map<string, string>();
  const documentState = { cookie: "" };

  beforeEach(() => {
    storage.clear();
    documentState.cookie = "";
    vi.stubGlobal("document", documentState);
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
  });

  it("reissues an expired token and supports two consecutive same-page mutations", async () => {
    const fetchMock = vi.fn(async (path: string | URL | Request, init?: RequestInit) => {
      if (requestPath(path) === "/api/runtime") {
        documentState.cookie = "agng_csrf=fresh-token";
        return Response.json({ mockExternalServices: true });
      }
      expect(new Headers(init?.headers).get("x-csrf-token")).toBe("fresh-token");
      return Response.json({ accepted: true }, { status: 202 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(api<{ accepted: boolean }>("/api/sync", { method: "POST" })).resolves.toEqual({
      accepted: true,
    });
    await expect(api<{ accepted: boolean }>("/api/sync", { method: "POST" })).resolves.toEqual({
      accepted: true,
    });
    expect(
      fetchMock.mock.calls.filter(([path]) => requestPath(path) === "/api/runtime"),
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([path]) => requestPath(path) === "/api/sync")).toHaveLength(
      2,
    );
  });

  it("refreshes and retries only a server-classified CSRF rejection", async () => {
    documentState.cookie = "agng_csrf=stale-token";
    let mutationCount = 0;
    const fetchMock = vi.fn(async (path: string | URL | Request, init?: RequestInit) => {
      if (requestPath(path) === "/api/runtime") {
        documentState.cookie = "agng_csrf=rotated-token";
        return Response.json({ mockExternalServices: true });
      }
      mutationCount += 1;
      const token = new Headers(init?.headers).get("x-csrf-token");
      if (mutationCount === 1) {
        expect(token).toBe("stale-token");
        return Response.json(
          { error: "CSRF validation failed.", code: "csrf_invalid" },
          { status: 403 },
        );
      }
      expect(token).toBe("rotated-token");
      return Response.json({ accepted: true }, { status: 202 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(api<{ accepted: boolean }>("/api/sync", { method: "POST" })).resolves.toEqual({
      accepted: true,
    });
    expect(mutationCount).toBe(2);
  });

  it("preserves safe grounded-chat stage and provider references from an SSE failure", async () => {
    documentState.cookie = "agng_csrf=fresh-token";
    const body = [
      'event: progress\ndata: {"message":"Retrieving"}\n\n',
      'event: error\ndata: {"error":"Generation was incomplete.","code":"provider_incomplete_max_output_tokens","stage":"answer_generation","retryable":true,"runId":"run-safe","requestId":"req-safe"}\n\n',
    ].join("");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })),
    );

    const failure = await streamApi(
      "/api/chat",
      { method: "POST", body: "{}" },
      () => undefined,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(StreamApiError);
    if (!(failure instanceof StreamApiError)) throw new Error("Expected StreamApiError.");
    expect(failure).toMatchObject({
      code: "provider_incomplete_max_output_tokens",
      stage: "answer_generation",
      retryable: true,
      runId: "run-safe",
      requestId: "req-safe",
    });
    expect(String(failure.message)).toContain("Stage: answer generation");
    expect(String(failure.message)).toContain("Run: run-safe");
    expect(String(failure.message)).toContain("Request: req-safe");
  });
});

describe("audited source selection", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
  });

  it("defaults a new binding to 18, preserves a subset, and invalidates it on binding change", () => {
    const firstBinding = "a".repeat(64);
    const secondBinding = "b".repeat(64);
    const initial = withStoredSourceSelection(snapshot(firstBinding));
    expect(initial.documents.filter((document) => document.selected)).toHaveLength(18);

    const subset = initial.documents.slice(0, 3).map((document) => document.id);
    persistSourceSelection(subset, firstBinding);
    const restricted = withStoredSourceSelection(snapshot(firstBinding));
    expect(
      restricted.documents.filter((document) => document.selected).map((document) => document.id),
    ).toEqual(subset);

    const rebound = withStoredSourceSelection(snapshot(secondBinding));
    expect(rebound.documents.filter((document) => document.selected)).toHaveLength(18);
  });
});

function snapshot(bindingSha256: string): MockStoreSnapshot {
  return {
    mode: "live",
    authenticated: true,
    connected: true,
    accountName: "Private Dropbox",
    privacyAccepted: true,
    sourceRoots: ["/Corpus/Input"],
    outputRoot: "/Corpus/Output",
    documents: Array.from(
      { length: 18 },
      (_, index): MockDocument => ({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        dropboxFileId: `id:corpus-${index + 1}`,
        revision: `rev-${index + 1}`,
        name: `Corpus ${index + 1}.txt`,
        path: `/Corpus/Input/Corpus ${index + 1}.txt`,
        extension: ".txt",
        bytes: 100,
        modifiedAt: "2026-07-15T00:00:00.000Z",
        status: "searchable",
        selected: false,
        regexHits: 1,
        checksum: String(index + 1).padStart(64, "0"),
        corpus17Id: `C${String(index + 1).padStart(2, "0")}`,
        serverAuthorized: true,
      }),
    ),
    runs: [],
    syntheses: [],
    artifacts: [],
    runtime: {
      executionMode: "Live Dropbox + OpenAI",
      corpus17BindingSha256: bindingSha256,
      corpus17Readiness: {
        state: "ready",
        expectedCount: 18,
        activatedFileCount: 18,
        searchableCount: 18,
        authorizedCount: 18,
        bindingCount: 18,
      },
    },
  };
}

function requestPath(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}
