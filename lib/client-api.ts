"use client";

import { AUDITED_CORPUS_SOURCE_COUNT } from "@agng/shared/runtime-identity";

import type { MockStoreSnapshot } from "./mock-store";

const selectedSourcesKey = "agng_authorized_document_ids";
const auditedSelectionKey = "agng_audited_source_selection_v2";
let csrfRefresh: Promise<void> | null = null;

interface ApiErrorPayload {
  error?: string;
  code?: string;
  requestId?: string;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = init.method?.toUpperCase() ?? "GET";
  let response = await request(path, init, method);
  let payload = (await response.json()) as T & ApiErrorPayload;
  if (isMutation(method) && response.status === 403 && payload.code === "csrf_invalid") {
    await refreshCsrfToken();
    response = await request(path, init, method);
    payload = (await response.json()) as T & ApiErrorPayload;
  }
  if (!response.ok) throw new Error(errorMessage(response.status, payload));
  return payload;
}

interface StreamEvent<T> {
  event: "progress" | "result" | "error";
  data: StreamFailurePayload | { message?: string } | T;
}

export interface StreamFailurePayload {
  error?: string;
  code?: string;
  stage?: string;
  retryable?: boolean;
  runId?: string;
  requestId?: string;
}

export class StreamApiError extends Error {
  readonly code: string | undefined;
  readonly stage: string | undefined;
  readonly retryable: boolean;
  readonly runId: string | undefined;
  readonly requestId: string | undefined;

  constructor(payload: StreamFailurePayload) {
    const references = [
      payload.stage ? `Stage: ${payload.stage.replaceAll("_", " ")}.` : "",
      payload.runId ? `Run: ${payload.runId}.` : "",
      payload.requestId ? `Request: ${payload.requestId}.` : "",
    ].filter(Boolean);
    super(
      `${payload.error ?? "Streamed request failed."}${references.length ? ` ${references.join(" ")}` : ""}`,
    );
    this.name = "StreamApiError";
    this.code = payload.code;
    this.stage = payload.stage;
    this.retryable = payload.retryable ?? false;
    this.runId = payload.runId;
    this.requestId = payload.requestId;
  }
}

export async function streamApi<T>(
  path: string,
  init: RequestInit,
  onProgress: (message: string) => void,
): Promise<T> {
  const method = init.method?.toUpperCase() ?? "GET";
  const streamInit = {
    ...init,
    headers: new Headers(init.headers),
  };
  streamInit.headers.set("accept", "text/event-stream");
  let response = await request(path, streamInit, method);
  if (isMutation(method) && response.status === 403) {
    const payload = (await response.json().catch(() => ({}))) as ApiErrorPayload;
    if (payload.code === "csrf_invalid") {
      await refreshCsrfToken();
      response = await request(path, streamInit, method);
    } else {
      throw new Error(errorMessage(response.status, payload));
    }
  }
  if (!response.ok || !response.body) {
    const payload = (await response.json().catch(() => ({}))) as ApiErrorPayload;
    throw new Error(errorMessage(response.status, payload));
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let result: T | undefined;
  for (;;) {
    const chunk = await reader.read();
    buffer += chunk.value ?? "";
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      if (!eventLine || !dataLine) continue;
      const event = eventLine.slice(7) as StreamEvent<T>["event"];
      const data = JSON.parse(dataLine.slice(6)) as StreamEvent<T>["data"];
      if (event === "progress") {
        const message = (data as { message?: string }).message;
        if (message) onProgress(message);
      } else if (event === "error") {
        throw new StreamApiError(data as StreamFailurePayload);
      } else if (event === "result") {
        result = data as T;
      }
    }
    if (chunk.done) break;
  }
  if (result === undefined) throw new Error("The streamed request ended without a result.");
  return result;
}

async function request(path: string, init: RequestInit, method: string): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  if (isMutation(method)) {
    let token = readCsrfToken();
    if (!token) {
      await refreshCsrfToken();
      token = readCsrfToken();
    }
    if (!token) {
      throw new Error("Secure request initialization failed. Reload or sign in again.");
    }
    headers.set("x-csrf-token", token);
  }
  return fetch(path, {
    ...init,
    headers,
    cache: "no-store",
    credentials: "same-origin",
  });
}

function readCsrfToken(): string | undefined {
  const encoded = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith("agng_csrf="))
    ?.slice("agng_csrf=".length);
  return encoded ? decodeURIComponent(encoded) : undefined;
}

async function refreshCsrfToken(): Promise<void> {
  csrfRefresh ??= fetch("/api/runtime", {
    cache: "no-store",
    credentials: "same-origin",
  })
    .then((response) => {
      if (!response.ok) throw new Error("Secure request initialization failed.");
    })
    .finally(() => {
      csrfRefresh = null;
    });
  await csrfRefresh;
}

function isMutation(method: string): boolean {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method);
}

function errorMessage(status: number, payload: ApiErrorPayload): string {
  if (status === 401) return "Your session expired. Refresh or sign in again.";
  const suffix = payload.requestId ? ` Request ${payload.requestId}.` : "";
  return `${payload.error ?? `Request failed (${status}).`}${suffix}`;
}

export function withStoredSourceSelection(snapshot: MockStoreSnapshot): MockStoreSnapshot {
  if (snapshot.mode !== "live") return snapshot;
  const bindingSha256 = snapshot.runtime.corpus17BindingSha256;
  const auditedSources = snapshot.documents
    .filter(
      (document) =>
        document.corpus17Id &&
        document.serverAuthorized === true &&
        document.status === "searchable",
    )
    .sort((left, right) => (left.corpus17Id ?? "").localeCompare(right.corpus17Id ?? ""));
  const storedAudited = readAuditedSelection();
  const useAuditedDefault =
    bindingSha256 !== undefined &&
    snapshot.runtime.corpus17Readiness?.state === "ready" &&
    auditedSources.length === AUDITED_CORPUS_SOURCE_COUNT;
  const selected = new Set(
    useAuditedDefault
      ? storedAudited?.bindingSha256 === bindingSha256
        ? storedAudited.documentIds
        : auditedSources.map((document) => document.id)
      : readStoredSourceIds(),
  );
  if (useAuditedDefault && storedAudited?.bindingSha256 !== bindingSha256) {
    persistSourceSelection([...selected], bindingSha256);
  }
  return {
    ...snapshot,
    documents: snapshot.documents.map((document) => ({
      ...document,
      selected: selected.has(document.id) && document.status === "searchable",
    })),
  };
}

export function persistSourceSelection(
  documentIds: readonly string[],
  bindingSha256?: string,
): void {
  const uniqueIds = [...new Set(documentIds)];
  window.sessionStorage.setItem(selectedSourcesKey, JSON.stringify(uniqueIds));
  if (bindingSha256) {
    window.sessionStorage.setItem(
      auditedSelectionKey,
      JSON.stringify({ bindingSha256, documentIds: uniqueIds }),
    );
  }
}

export function readStoredSourceIds(): string[] {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(selectedSourcesKey) ?? "[]") as unknown;
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string").slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

function readAuditedSelection(): { bindingSha256: string; documentIds: string[] } | undefined {
  try {
    const value = JSON.parse(
      window.sessionStorage.getItem(auditedSelectionKey) ?? "null",
    ) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (
      typeof record.bindingSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(record.bindingSha256) ||
      !Array.isArray(record.documentIds)
    ) {
      return undefined;
    }
    return {
      bindingSha256: record.bindingSha256,
      documentIds: record.documentIds
        .filter((item): item is string => typeof item === "string")
        .slice(0, 100),
    };
  } catch {
    return undefined;
  }
}
