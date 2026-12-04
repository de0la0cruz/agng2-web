import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalizeJson, sha256Hex } from "@agng/cloud-contracts";
import type { CloudOwnerMemberExportRecord } from "@agng/db";
import { describe, expect, it } from "vitest";

import { readExactOwnerMemberExportFile, resolveOwnerExportDirectory } from "./cloud-owner-export";

const commandId = "123e4567-e89b-42d3-a456-426614174001";
const exportId = "123e4567-e89b-42d3-a456-426614174002";
const memberId = "123e4567-e89b-42d3-a456-426614174003";

describe("local exact-command owner export reader", () => {
  it("returns a strict retrieval only after private-file and exact-byte verification", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agng-web-owner-export-"));
    const document = canonicalDocument();
    try {
      await writeFile(join(directory, `${exportId}.json`), document, { mode: 0o600 });

      const result = await readExactOwnerMemberExportFile({
        metadata: metadata(document),
        directory,
        observedAt: new Date("2026-07-17T00:00:00.000Z"),
      });

      expect(result.commandId).toBe(commandId);
      expect(result.canonicalDocument).toBe(document);
      expect(result.documentSha256).toBe(sha256Hex(document));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects path substitution, expiry, permissive modes, and same-size tampering", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agng-web-owner-export-"));
    const document = canonicalDocument();
    const path = join(directory, `${exportId}.json`);
    try {
      await writeFile(path, document, { mode: 0o600 });
      await expect(
        readExactOwnerMemberExportFile({
          metadata: metadata(document, { localRelativePath: "../../.env" }),
          directory,
          observedAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ).rejects.toThrow(/locator/u);
      await expect(
        readExactOwnerMemberExportFile({
          metadata: metadata(document),
          directory,
          observedAt: new Date("2026-07-24T00:00:00.000Z"),
        }),
      ).rejects.toThrow(/expired/u);

      await chmod(path, 0o644);
      await expect(
        readExactOwnerMemberExportFile({
          metadata: metadata(document),
          directory,
          observedAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ).rejects.toThrow(/owner-only/u);

      await chmod(path, 0o600);
      const tampered = document.replace('"displayName":"Member"', '"displayName":"Tamper"');
      expect(Buffer.byteLength(tampered)).toBe(Buffer.byteLength(document));
      await writeFile(path, tampered);
      await expect(
        readExactOwnerMemberExportFile({
          metadata: metadata(document),
          directory,
          observedAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ).rejects.toThrow(/integrity/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("accepts only an absolute configured storage root", () => {
    expect(
      resolveOwnerExportDirectory({ CLOUD_BRIDGE_OWNER_EXPORT_DIR: "/private/tmp/exports" }),
    ).toBe("/private/tmp/exports");
    expect(() =>
      resolveOwnerExportDirectory({ CLOUD_BRIDGE_OWNER_EXPORT_DIR: "relative/exports" }),
    ).toThrow(/absolute/u);
  });
});

function metadata(
  document: string,
  overrides: Partial<CloudOwnerMemberExportRecord> = {},
): CloudOwnerMemberExportRecord {
  return {
    id: "123e4567-e89b-42d3-a456-426614174005",
    tenantId: "123e4567-e89b-42d3-a456-426614174004",
    commandId,
    exportId,
    internalMemberId: memberId,
    documentSha256: sha256Hex(document),
    documentBytes: Buffer.byteLength(document, "utf8"),
    recordCount: 4,
    exportRowVersion: 3,
    localRelativePath: `owner-exports/${exportId}.json`,
    finalizedAt: new Date("2026-07-16T16:01:00.000Z"),
    retentionExpiresAt: new Date("2026-07-23T16:01:00.000Z"),
    retrievedAt: new Date("2026-07-16T16:02:00.000Z"),
    createdAt: new Date("2026-07-16T16:02:00.000Z"),
    updatedAt: new Date("2026-07-16T16:02:00.000Z"),
    ...overrides,
  };
}

function canonicalDocument(): string {
  return canonicalizeJson({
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
}
