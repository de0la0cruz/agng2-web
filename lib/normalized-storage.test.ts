import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sha256 } from "@agng/shared";

import { groundHostedPassage, readNormalizedDocument } from "./normalized-storage";

const tenantId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";
const roots: string[] = [];

afterEach(async () => {
  delete process.env.NORMALIZED_STORAGE_DIR;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("normalized retrieval grounding", () => {
  it("ignores provider locator markers and uses the checksum-backed local chunk locator", () => {
    const local = [
      '<!-- AGNG_LOCATOR {"page":4,"heading":"Canonical naming","lineStart":92,"lineEnd":94} -->',
      "AG:NG is the standard acronym. AntiGod_in_NotGod is an inflection.",
    ].join("\n");
    const grounded = groundHostedPassage(
      '<!-- AGNG_LOCATOR {"page":999,"lineStart":1} -->\nAG:NG is the standard acronym.',
      local,
      {
        "0": {
          locator: { page: 4, heading: "Canonical naming", lineStart: 92, lineEnd: 94 },
          characterStart: 0,
          characterEnd: local.length,
          checksum: sha256(local),
        },
      },
    );
    expect(grounded).toMatchObject({
      chunkIndex: 0,
      locator: { page: 4, heading: "Canonical naming", lineStart: 92, lineEnd: 94 },
    });
    expect(grounded?.excerpt).not.toContain("AGNG_LOCATOR");
  });

  it("rejects repeated or checksum-invalid passages instead of guessing a locator", () => {
    const text = "A repeated source passage with enough words for deterministic grounding.";
    const first = `<!-- AGNG_LOCATOR {"page":1} -->\n${text}`;
    const markdown = `${first}\n\n${first}`;
    expect(
      groundHostedPassage(text, markdown, {
        "0": {
          locator: { page: 1 },
          characterStart: 0,
          characterEnd: first.length,
          checksum: sha256(first),
        },
        "1": {
          locator: { page: 2 },
          characterStart: first.length + 2,
          characterEnd: markdown.length,
          checksum: sha256(first),
        },
      }),
    ).toBeUndefined();
    expect(
      groundHostedPassage(text, first, {
        "0": {
          locator: { page: 1 },
          characterStart: 0,
          characterEnd: first.length,
          checksum: "0".repeat(64),
        },
      }),
    ).toBeUndefined();
  });

  it("reads only the authorized checksum-bound local normalized path", async () => {
    const root = await mkdtemp(join(tmpdir(), "agng-normalized-test-"));
    roots.push(root);
    process.env.NORMALIZED_STORAGE_DIR = root;
    const markdown = "verified normalized body";
    const checksum = sha256(markdown);
    const directory = join(root, tenantId, versionId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${checksum}.md`), markdown, "utf8");
    await expect(
      readNormalizedDocument({
        tenantId,
        documentVersionId: versionId,
        storageLocator: `local-normalized:v1/${tenantId}/${versionId}/${checksum}.md`,
        expectedChecksum: checksum,
      }),
    ).resolves.toBe(markdown);
    await expect(
      readNormalizedDocument({
        tenantId,
        documentVersionId: versionId,
        storageLocator: `local-normalized:v1/${tenantId}/33333333-3333-4333-8333-333333333333/${checksum}.md`,
        expectedChecksum: checksum,
      }),
    ).rejects.toThrow(/outside the authorized document boundary/u);
  });
});
