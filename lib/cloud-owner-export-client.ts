const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const maximumDocumentBytes = 2 * 1024 * 1024;

export interface RetrievedOwnerExport {
  commandId: string;
  exportId: string;
  internalMemberId: string;
  documentSha256: string;
  documentBytes: number;
  recordCount: number;
  rowVersion: number;
  finalizedAt: string;
  retentionExpiresAt: string;
  canonicalDocument: string;
  bytes: Uint8Array;
}

/** Browser read is one exact command GET; it has no discovery/list or cloud Storage capability. */
export async function retrieveOwnerExportByCommand(
  commandId: string,
  fetchImplementation: typeof fetch = fetch,
): Promise<RetrievedOwnerExport> {
  const exactCommandId = commandId.trim().toLowerCase();
  if (!uuidPattern.test(exactCommandId)) {
    throw new Error("Enter the exact export command UUID.");
  }
  const response = await fetchImplementation(
    `/api/cloud-control/exports/${encodeURIComponent(exactCommandId)}`,
    {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: { accept: "application/json" },
    },
  );
  if (!response.ok) throw new Error(httpFailure(response.status));
  if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new Error("The local export response had an unexpected media type.");
  }

  const documentBytes = boundedIntegerHeader(response, "content-length", 2, maximumDocumentBytes);
  const responseCommandId = requiredHeader(response, "x-agng-owner-export-command-id");
  const documentSha256 = requiredHeader(response, "x-agng-owner-export-document-sha256");
  const exportId = requiredHeader(response, "x-agng-owner-export-export-id");
  const internalMemberId = requiredHeader(response, "x-agng-owner-export-member-id");
  const recordCount = boundedIntegerHeader(response, "x-agng-owner-export-record-count", 0, 10_000);
  const rowVersion = boundedIntegerHeader(
    response,
    "x-agng-owner-export-row-version",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const finalizedAt = requiredIsoHeader(response, "x-agng-owner-export-finalized-at");
  const retentionExpiresAt = requiredIsoHeader(
    response,
    "x-agng-owner-export-retention-expires-at",
  );
  if (
    responseCommandId !== exactCommandId ||
    !uuidPattern.test(exportId) ||
    !uuidPattern.test(internalMemberId) ||
    !sha256Pattern.test(documentSha256) ||
    Date.parse(retentionExpiresAt) <= Date.parse(finalizedAt)
  ) {
    throw new Error("The local export response metadata failed exact binding verification.");
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== documentBytes || (await browserSha256(bytes)) !== documentSha256) {
    throw new Error("The local export response failed exact byte verification.");
  }
  let canonicalDocument: string;
  let document: unknown;
  try {
    canonicalDocument = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    document = JSON.parse(canonicalDocument) as unknown;
  } catch {
    throw new Error("The local export response was not valid UTF-8 JSON.");
  }
  if (
    !isRecord(document) ||
    document.exportVersion !== "agng-member-export-v1" ||
    document.exportId !== exportId ||
    document.internalMemberId !== internalMemberId
  ) {
    throw new Error("The local export document identity did not match its receipt.");
  }
  return {
    commandId: exactCommandId,
    exportId,
    internalMemberId,
    documentSha256,
    documentBytes,
    recordCount,
    rowVersion,
    finalizedAt,
    retentionExpiresAt,
    canonicalDocument,
    bytes,
  };
}

async function browserSha256(bytes: Uint8Array): Promise<string> {
  const exactBuffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(exactBuffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", exactBuffer);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function requiredHeader(response: Response, name: string): string {
  const value = response.headers.get(name)?.trim();
  if (!value) throw new Error("The local export response was missing integrity metadata.");
  return value;
}

function boundedIntegerHeader(
  response: Response,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const value = Number(requiredHeader(response, name));
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error("The local export response had invalid bounded metadata.");
  }
  return value;
}

function requiredIsoHeader(response: Response, name: string): string {
  const value = requiredHeader(response, name);
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error("The local export response had invalid timestamp metadata.");
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpFailure(status: number): string {
  if (status === 401) return "Your session expired. Refresh or sign in again.";
  if (status === 403) return "Owner access is required to retrieve this export.";
  if (status === 404) return "No unexpired finalized export exists for that exact command.";
  if (status === 429) return "Too many export retrieval attempts. Retry shortly.";
  return "The finalized owner export could not be retrieved.";
}
