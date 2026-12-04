import { assertOutputRootSeparate, normalizeDropboxPath } from "@agng/dropbox";

export interface ExistingCorpusRootBoundary {
  id: string;
  displayPath: string;
  status: "active" | "paused" | "deleted";
}

export interface CorpusBoundaryPlan {
  sourceRoots: string[];
  outputRoot: string;
  pauseRootIds: string[];
}

/**
 * Build one fail-closed replacement plan for corpus roots. Historical roots
 * remain part of output-overlap validation until they are explicitly deleted,
 * while omitted active roots are paused by the caller in the same transaction.
 */
export function planCorpusBoundaryUpdate(input: {
  submittedSourceRoots: readonly string[];
  submittedOutputRoot: string;
  existingRoots: readonly ExistingCorpusRootBoundary[];
}): CorpusBoundaryPlan {
  const sourceRoots = uniqueDropboxPaths(input.submittedSourceRoots);
  const outputRoot = normalizeDropboxPath(input.submittedOutputRoot);
  const existingNonDeleted = input.existingRoots.filter((root) => root.status !== "deleted");
  const protectedSourceRoots = uniqueDropboxPaths([
    ...existingNonDeleted.map((root) => root.displayPath),
    ...sourceRoots,
  ]);
  assertOutputRootSeparate(outputRoot, protectedSourceRoots);

  const submittedKeys = new Set(sourceRoots.map(pathKey));
  return {
    sourceRoots,
    outputRoot,
    pauseRootIds: existingNonDeleted
      .filter((root) => root.status === "active" && !submittedKeys.has(pathKey(root.displayPath)))
      .map((root) => root.id),
  };
}

function uniqueDropboxPaths(paths: readonly string[]): string[] {
  const unique = new Map<string, string>();
  for (const path of paths) {
    const normalized = normalizeDropboxPath(path);
    const key = pathKey(normalized);
    if (!unique.has(key)) unique.set(key, normalized);
  }
  return [...unique.values()];
}

function pathKey(path: string): string {
  return normalizeDropboxPath(path).toLocaleLowerCase("en-US");
}
