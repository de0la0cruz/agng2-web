import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  OwnerMemberExportRetrievalSchema,
  sha256Hex,
  type OwnerMemberExportRetrieval,
} from "@agng/cloud-contracts";
import {
  loadUnexpiredCloudOwnerMemberExport,
  type CloudOwnerMemberExportRecord,
  type Database,
} from "@agng/db";

export function resolveOwnerExportDirectory(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const directory =
    environment.CLOUD_BRIDGE_OWNER_EXPORT_DIR?.trim() ||
    join(homedir(), "Library", "Application Support", "AGNG Corpus Architect", "owner-exports");
  if (!isAbsolute(directory) || directory.includes("\0")) {
    throw new Error("CLOUD_BRIDGE_OWNER_EXPORT_DIR must be an absolute local path.");
  }
  return directory;
}

export async function loadLocalOwnerMemberExport(input: {
  db: Database;
  tenantId: string;
  commandId: string;
  observedAt?: Date;
  directory?: string;
}): Promise<OwnerMemberExportRetrieval | undefined> {
  const observedAt = input.observedAt ?? new Date();
  const metadata = await loadUnexpiredCloudOwnerMemberExport(
    input.db,
    input.tenantId,
    input.commandId,
    observedAt,
  );
  if (!metadata) return undefined;
  return readExactOwnerMemberExportFile({
    metadata,
    directory: input.directory ?? resolveOwnerExportDirectory(),
    observedAt,
  });
}

/**
 * Reopens only the exact metadata-bound file and verifies ownership, mode, size, digest, strict
 * schema, canonical JSON, and envelope bindings before any response can expose its bytes.
 */
export async function readExactOwnerMemberExportFile(input: {
  metadata: CloudOwnerMemberExportRecord;
  directory: string;
  observedAt: Date;
}): Promise<OwnerMemberExportRetrieval> {
  const { metadata, observedAt } = input;
  if (!isAbsolute(input.directory) || input.directory.includes("\0")) {
    throw new Error("Owner export storage must use an absolute path.");
  }
  if (
    !Number.isFinite(observedAt.getTime()) ||
    metadata.retentionExpiresAt.getTime() <= observedAt.getTime()
  ) {
    throw new Error("The local owner export is expired or has an invalid observation time.");
  }
  const expectedRelativePath = `owner-exports/${metadata.exportId}.json`;
  if (metadata.localRelativePath !== expectedRelativePath) {
    throw new Error("Owner export metadata contains an invalid local locator.");
  }

  await assertPrivateDirectory(input.directory);
  const handle = await open(
    join(input.directory, `${metadata.exportId}.json`),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  let bytes: Buffer;
  try {
    const file = await handle.stat();
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.nlink !== 1 ||
      Number(file.uid) !== currentUid() ||
      (Number(file.mode) & 0o777) !== 0o600 ||
      Number(file.size) !== metadata.documentBytes ||
      Number(file.size) > 2 * 1024 * 1024
    ) {
      throw new Error("The local owner export is not an exact owner-only regular file.");
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  if (bytes.byteLength !== metadata.documentBytes || sha256Hex(bytes) !== metadata.documentSha256) {
    throw new Error("The local owner export failed exact integrity verification.");
  }

  let canonicalDocument: string;
  try {
    canonicalDocument = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The local owner export is not valid UTF-8.");
  }
  return OwnerMemberExportRetrievalSchema.parse({
    resultVersion: "agng-owner-member-export-retrieval-v1",
    commandId: metadata.commandId,
    exportId: metadata.exportId,
    internalMemberId: metadata.internalMemberId,
    state: "finalized",
    canonicalDocument,
    documentSha256: metadata.documentSha256,
    documentBytes: metadata.documentBytes,
    recordCount: metadata.recordCount,
    rowVersion: metadata.exportRowVersion,
    finalizedAt: metadata.finalizedAt.toISOString(),
    retentionExpiresAt: metadata.retentionExpiresAt.toISOString(),
  });
}

async function assertPrivateDirectory(directory: string): Promise<void> {
  const metadata = await lstat(directory);
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    Number(metadata.uid) !== currentUid() ||
    (Number(metadata.mode) & 0o077) !== 0
  ) {
    throw new Error("Owner export storage must be an owner-only real directory (0700). ");
  }
}

function currentUid(): number {
  if (!process.getuid) throw new Error("Owner export storage requires POSIX ownership.");
  return process.getuid();
}
