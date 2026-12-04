import { sha256Hex } from "@agng/cloud-contracts";
import { describe, expect, it, vi } from "vitest";

import { retrieveOwnerExportByCommand } from "./cloud-owner-export-client";

const commandId = "123e4567-e89b-42d3-a456-426614174001";
const exportId = "123e4567-e89b-42d3-a456-426614174002";
const memberId = "123e4567-e89b-42d3-a456-426614174003";
const canonicalDocument = JSON.stringify({
  exportVersion: "agng-member-export-v1",
  exportId,
  internalMemberId: memberId,
});

describe("exact-command owner export browser client", () => {
  it("uses one no-store exact-command GET and verifies its bytes and receipt headers", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () => exactResponse());

    const result = await retrieveOwnerExportByCommand(commandId, fetchImplementation);

    expect(result.canonicalDocument).toBe(canonicalDocument);
    expect(result.documentSha256).toBe(sha256Hex(canonicalDocument));
    expect(fetchImplementation).toHaveBeenCalledWith(
      `/api/cloud-control/exports/${commandId}`,
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      }),
    );
    expect(fetchImplementation.mock.calls[0]?.[0]).not.toContain("?");
  });

  it("rejects invalid command input without a request", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    await expect(
      retrieveOwnerExportByCommand("not-an-export-command", fetchImplementation),
    ).rejects.toThrow(/exact export command UUID/u);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects command substitution and tampered response bytes", async () => {
    await expect(
      retrieveOwnerExportByCommand(commandId, async () =>
        exactResponse({
          "x-agng-owner-export-command-id": "123e4567-e89b-42d3-a456-426614174099",
        }),
      ),
    ).rejects.toThrow(/binding/u);

    await expect(
      retrieveOwnerExportByCommand(commandId, async () => {
        const response = exactResponse();
        return new Response(canonicalDocument.replace("member", "tamper"), {
          headers: response.headers,
        });
      }),
    ).rejects.toThrow(/byte verification/u);
  });

  it("maps absence without exposing server internals", async () => {
    await expect(
      retrieveOwnerExportByCommand(
        commandId,
        async () =>
          new Response("{}", { status: 404, headers: { "content-type": "application/json" } }),
      ),
    ).rejects.toThrow("No unexpired finalized export exists for that exact command.");
  });
});

function exactResponse(overrides: Record<string, string> = {}): Response {
  return new Response(canonicalDocument, {
    headers: {
      "content-length": String(Buffer.byteLength(canonicalDocument)),
      "content-type": "application/json; charset=utf-8",
      "x-agng-owner-export-command-id": commandId,
      "x-agng-owner-export-document-sha256": sha256Hex(canonicalDocument),
      "x-agng-owner-export-export-id": exportId,
      "x-agng-owner-export-member-id": memberId,
      "x-agng-owner-export-record-count": "4",
      "x-agng-owner-export-row-version": "3",
      "x-agng-owner-export-finalized-at": "2026-07-16T16:01:00.000Z",
      "x-agng-owner-export-retention-expires-at": "2026-07-23T16:01:00.000Z",
      ...overrides,
    },
  });
}
