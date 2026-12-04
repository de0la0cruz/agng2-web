import { readFile, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import type { NormalizedChunkLocator } from "@agng/db";
import { locatorSchema, sha256, type SourceLocator } from "@agng/shared";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const SHA256 = "[a-f0-9]{64}";
const LOCATOR = new RegExp(`^local-normalized:v1/(${UUID})/(${UUID})/(${SHA256})\\.md$`, "iu");
const TRUSTED_MARKER = /^<!-- AGNG_(?:SOURCE|LOCATOR) \{[^\r\n]*\} -->\r?\n?/gmu;
const MAX_NORMALIZED_BYTES = 8 * 1024 * 1024;

export interface NormalizedReadBoundary {
  tenantId: string;
  documentVersionId: string;
  storageLocator: string;
  expectedChecksum: string;
}

export async function readNormalizedDocument(input: NormalizedReadBoundary): Promise<string> {
  const parsed = LOCATOR.exec(input.storageLocator);
  if (!parsed || parsed[1] !== input.tenantId || parsed[2] !== input.documentVersionId) {
    throw new Error("Normalized storage locator is outside the authorized document boundary.");
  }
  if (parsed[3] !== input.expectedChecksum) {
    throw new Error("Normalized storage locator checksum does not match its database record.");
  }
  const root = resolve(process.env.NORMALIZED_STORAGE_DIR ?? resolve("data", "normalized"));
  const path = contained(root, `${parsed[1]}/${parsed[2]}/${parsed[3]}.md`);
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > MAX_NORMALIZED_BYTES) {
    throw new Error("Normalized source exceeds the retrieval safety boundary.");
  }
  const markdown = await readFile(path, "utf8");
  if (sha256(markdown) !== input.expectedChecksum) {
    throw new Error("Normalized source failed its integrity check.");
  }
  return markdown;
}

export interface GroundedHostedPassage {
  locator: SourceLocator;
  excerpt: string;
  chunkIndex: number;
  annotationText: string;
  characterStart: number;
  characterEnd: number;
}

/**
 * Grounds provider-returned text against the immutable local normalized chunks.
 * Provider marker placement is never trusted. Ambiguous repeated passages are
 * rejected instead of receiving a guessed source location.
 */
export function groundHostedPassage(
  providerText: string,
  markdown: string,
  locatorMap: Readonly<Record<string, NormalizedChunkLocator>>,
): GroundedHostedPassage | undefined {
  const provider = searchableText(providerText);
  if (canonicalText(provider).length < 16) return undefined;
  const candidates = Object.entries(locatorMap).flatMap(([key, record]) => {
    const chunkIndex = Number.parseInt(key, 10);
    if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0) return [];
    const locator = locatorSchema.safeParse(record.locator);
    if (!locator.success) return [];
    if (
      !Number.isSafeInteger(record.characterStart) ||
      !Number.isSafeInteger(record.characterEnd) ||
      record.characterStart < 0 ||
      record.characterEnd <= record.characterStart ||
      record.characterEnd > markdown.length
    ) {
      return [];
    }
    const rawChunk = markdown.slice(record.characterStart, record.characterEnd);
    if (sha256(rawChunk) !== record.checksum) return [];
    const excerpt = searchableText(rawChunk);
    if (!excerpt) return [];
    const score = passageMatchScore(provider, excerpt);
    return score === undefined
      ? []
      : [
          {
            chunkIndex,
            locator: locator.data,
            excerpt: excerpt.slice(0, 4_000),
            annotationText: annotationTextWithMaskedMarkers(rawChunk.slice(0, 8_000)),
            characterStart: record.characterStart,
            characterEnd: Math.min(record.characterEnd, record.characterStart + 8_000),
            score,
          },
        ];
  });
  candidates.sort((left, right) => right.score - left.score || left.chunkIndex - right.chunkIndex);
  const best = candidates[0];
  if (!best || best.score < 0.72) return undefined;
  const runnerUp = candidates[1];
  if (runnerUp && Math.abs(best.score - runnerUp.score) < 0.08) return undefined;
  return {
    locator: best.locator,
    excerpt: best.excerpt,
    chunkIndex: best.chunkIndex,
    annotationText: best.annotationText,
    characterStart: best.characterStart,
    characterEnd: best.characterEnd,
  };
}

function passageMatchScore(providerText: string, localText: string): number | undefined {
  const provider = canonicalText(providerText);
  const local = canonicalText(localText);
  if (!provider || !local) return undefined;
  if (local.includes(provider)) return 1;
  if (provider.includes(local) && local.length >= 32) return 0.98;

  const providerShingles = shingles(tokenize(provider), 4);
  const localShingles = shingles(tokenize(local), 4);
  if (providerShingles.size === 0 || localShingles.size === 0) return undefined;
  let shared = 0;
  for (const shingle of providerShingles) {
    if (localShingles.has(shingle)) shared += 1;
  }
  const providerCoverage = shared / providerShingles.size;
  const localCoverage = shared / localShingles.size;
  return providerCoverage * 0.8 + Math.min(1, localCoverage) * 0.2;
}

function searchableText(value: string): string {
  return value
    .replace(TRUSTED_MARKER, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function annotationTextWithMaskedMarkers(value: string): string {
  return value.replace(TRUSTED_MARKER, (marker) => " ".repeat(marker.length));
}

function canonicalText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{White_Space}\u200B]+/gu, " ")
    .trim();
}

function tokenize(value: string): string[] {
  return value.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}_:•-]+/gu) ?? [];
}

function shingles(tokens: readonly string[], width: number): Set<string> {
  const result = new Set<string>();
  if (tokens.length < width) {
    if (tokens.length > 0) result.add(tokens.join(" "));
    return result;
  }
  for (let index = 0; index <= tokens.length - width; index += 1) {
    result.add(tokens.slice(index, index + width).join(" "));
  }
  return result;
}

function contained(root: string, relativePath: string): string {
  const target = resolve(root, relativePath);
  const traversal = relative(root, target);
  if (traversal === ".." || traversal.startsWith(`..${sep}`) || traversal.startsWith(sep)) {
    throw new Error("Normalized storage locator escaped its configured root.");
  }
  return target;
}
