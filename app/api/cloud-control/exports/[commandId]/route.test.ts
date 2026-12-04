import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import {
  OwnerMemberExportRetrievalSchema,
  canonicalizeJson,
  sha256Hex,
} from "@agng/cloud-contracts";

import { createOwnerExportGetHandler } from "../../../../../lib/cloud-owner-export-route";

const commandId = "123e4567-e89b-42d3-a456-426614174001";
const exportId = "123e4567-e89b-42d3-a456-426614174002";
const memberId = "123e4567-e89b-42d3-a456-426614174003";
const tenantId = "123e4567-e89b-42d3-a456-426614174004";

describe("owner-only exact-command export route", () => {
  it("rejects invalid identifiers and query parameters before authorization or reads", async () => {
    const authorize = vi.fn(async () => ({ tenantId }));
    const load = vi.fn(async () => retrieval());
    const get = createOwnerExportGetHandler({ authorize, load });

    const invalid = await get(
      new NextRequest("http://localhost/api/cloud-control/exports/not-a-command"),
      { params: Promise.resolve({ commandId: "not-a-command" }) },
    );
    const queried = await get(
      new NextRequest(
        `http://localhost/api/cloud-control/exports/${commandId}?exportId=${exportId}`,
      ),
      { params: Promise.resolve({ commandId }) },
    );

    expect(invalid.status).toBe(404);
    expect(queried.status).toBe(404);
    expect(invalid.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(queried.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(authorize).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("requires owner authorization and never performs a metadata read after denial", async () => {
    const denied = new Error("Owner access is required.");
    denied.name = "AuthorizationError";
    const load = vi.fn(async () => retrieval());
    const get = createOwnerExportGetHandler({
      authorize: async () => Promise.reject(denied),
      load,
    });

    const response = await get(
      new NextRequest(`http://localhost/api/cloud-control/exports/${commandId}`),
      { params: Promise.resolve({ commandId }) },
    );

    expect(response.status).toBe(403);
    expect(load).not.toHaveBeenCalled();
  });

  it("returns a generic absence for an exact command with no unexpired local receipt", async () => {
    const get = createOwnerExportGetHandler({
      authorize: async () => ({ tenantId }),
      load: async () => undefined,
    });

    const response = await get(
      new NextRequest(`http://localhost/api/cloud-control/exports/${commandId}`),
      { params: Promise.resolve({ commandId }) },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Finalized owner export was not found." });
  });

  it("returns only exact canonical bytes with no-store integrity metadata", async () => {
    const result = retrieval();
    const load = vi.fn(async () => result);
    const get = createOwnerExportGetHandler({
      authorize: async () => ({ tenantId }),
      load,
    });

    const response = await get(
      new NextRequest(`http://localhost/api/cloud-control/exports/${commandId}`),
      { params: Promise.resolve({ commandId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(result.canonicalDocument);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("content-length")).toBe(String(result.documentBytes));
    expect(response.headers.get("x-agng-owner-export-command-id")).toBe(commandId);
    expect(response.headers.get("x-agng-owner-export-document-sha256")).toBe(result.documentSha256);
    expect(response.headers.get("content-disposition")).toContain(exportId);
    expect(load).toHaveBeenCalledWith(tenantId, commandId);
  });
});

function retrieval() {
  const canonicalDocument = canonicalizeJson({
    exportVersion: "agng-member-export-v1",
    exportId,
    internalMemberId: memberId,
    generatedAt: "2026-07-16T16:00:00.000Z",
    profile: {
      displayName: "Member",
      locale: "en-US",
      timezone: "UTC",
      accessibilityPreferences: {},
    },
    settings: {
      conversationProjectionEnabled: false,
      memoryEnabled: false,
      defaultRetentionDays: 30,
      preferences: {},
    },
    policyAcceptance: {
      privacyVersionAccepted: "privacy-v1",
      termsVersionAccepted: "terms-v1",
      acceptedAt: "2026-07-16T15:00:00.000Z",
    },
    uploads: [],
    jobs: [],
    artifacts: [],
    namedMemory: [],
    deletionState: [],
    safeAuditHistory: [],
    localItemsDisclosure:
      "Canonical local-only request, source, and result bodies are unavailable while the owner station is offline.",
  });
  return OwnerMemberExportRetrievalSchema.parse({
    resultVersion: "agng-owner-member-export-retrieval-v1",
    commandId,
    exportId,
    internalMemberId: memberId,
    state: "finalized",
    canonicalDocument,
    documentSha256: sha256Hex(canonicalDocument),
    documentBytes: Buffer.byteLength(canonicalDocument, "utf8"),
    recordCount: 4,
    rowVersion: 3,
    finalizedAt: "2026-07-16T16:01:00.000Z",
    retentionExpiresAt: "2026-07-23T16:01:00.000Z",
  });
}
