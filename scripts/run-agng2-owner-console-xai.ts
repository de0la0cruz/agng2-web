import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  LIBRARY_REGISTRY_SHA256,
  assertGenerationProviderTurn,
  recordCompletedGenerationRun,
} from "@agng/regex-ontology";

import {
  AGNG2_OWNER_CONSOLE_KEY,
  AGNG2_OWNER_CONSOLE_QUERY,
  agng2OwnerConsoleSources,
  generationToMarkdown,
} from "../lib/agng2-owner-console-definition";
import {
  generateOwnerConsoleXaiEssays,
  resolveAgngRepositoryRoot,
} from "../lib/agng2-owner-console-server";

const root = resolveAgngRepositoryRoot();
const startedAtUtc = new Date().toISOString();
const providerRotation = assertGenerationProviderTurn("xai");
const providerJournalPath = path.join(
  root,
  "knowledge",
  "regex",
  "canon",
  "provider-alternation.jsonl",
);
const providerJournal = await readFile(providerJournalPath, "utf8");
const providerJournalSha256 = createHash("sha256").update(providerJournal).digest("hex");
const latestCanonicalEntry = JSON.parse(providerJournal.trim().split("\n").at(-1) ?? "{}") as {
  run_index?: number;
  run_id?: string;
  provider?: string;
};

const generation = await generateOwnerConsoleXaiEssays(AGNG2_OWNER_CONSOLE_QUERY, {
  idempotencyKey: `agng2-owner-console-xai-${Date.now()}`,
});
const relativeRunDirectory = path.join(
  "GENERATIONS",
  "RLDLOMLAN",
  "agng2-owner-console-xai",
  generation.runId,
);
const runDirectory = path.join(root, relativeRunDirectory);
await mkdir(path.dirname(runDirectory), { recursive: true });
await mkdir(runDirectory, { recursive: false });

const json = `${JSON.stringify(generation, null, 2)}\n`;
const markdown = `${generationToMarkdown(generation)}\n`;
const catalog = `${JSON.stringify(
  {
    schema: "agng2-owner-console-source-catalog-v1",
    consoleKey: AGNG2_OWNER_CONSOLE_KEY,
    bounded: true,
    exhaustivePerseusClaimed: false,
    sources: agng2OwnerConsoleSources,
  },
  null,
  2,
)}\n`;
const providerRotationEvidence = `${JSON.stringify(
  {
    schema: "agng2-provider-rotation-evidence-v1",
    runId: generation.runId,
    provider: "xai",
    model: generation.model,
    canonRule: "EDC-02",
    providerDisplayName: "xAI Grok",
    providerRunIndex: providerRotation.nextRunIndex,
    priorProvider: providerRotation.lastProvider,
    canonicalProviderRotationSatisfied: true,
    providerRotationAmendmentSha256: providerRotation.amendmentSha256,
    providerJournalMutationRequiredAfterArtifactCommit: true,
    providerJournalMutatedAtEvidenceWrite: false,
    providerJournalSha256,
    latestCanonicalEntry,
    status: "PROVIDER_ROTATION_MATCH_OWNER_REVIEW_GENERATION",
    admitted: false,
    published: false,
    green: false,
    live: false,
  },
  null,
  2,
)}\n`;
const links = [
  "# AGNG2 xAI Owner Console links",
  "",
  `- Console key: \`${AGNG2_OWNER_CONSOLE_KEY}\``,
  "- Provider: xAI via the server-side Grok API configuration.",
  "- The xAI API key remains server-only and is never a playable link or exported key.",
  "- xAI Grok is the third EDC-02 provider and may run only on its scheduled turn after Claude.",
  "",
  "## External research links",
  "",
  ...agng2OwnerConsoleSources.map(
    (source) => `- [${source.id}] [${source.author} — ${source.title}](${source.url})`,
  ),
  "",
].join("\n");

const files = new Map([
  ["GENERATION.json", json],
  ["WHO_AM_I_21_LOVE_ESSAYS_XAI.md", markdown],
  ["RESEARCH_SOURCE_CATALOG.v1.json", catalog],
  ["PROVIDER_ROTATION.v1.json", providerRotationEvidence],
  ["OWNER_CONSOLE_LINKS.md", links],
]);
for (const [name, body] of files) {
  await writeFile(path.join(runDirectory, name), body, { encoding: "utf8", flag: "wx" });
}

const digests = Object.fromEntries(
  [...files].map(([name, body]) => [name, createHash("sha256").update(body).digest("hex")]),
);
const receipt = `${JSON.stringify(
  {
    schema: "agng2-owner-console-xai-run-receipt-v1",
    runId: generation.runId,
    generatedAt: generation.generatedAt,
    consoleKey: AGNG2_OWNER_CONSOLE_KEY,
    query: AGNG2_OWNER_CONSOLE_QUERY,
    provider: generation.provider,
    model: generation.model,
    responseId: generation.responseId,
    providerCalls: 1,
    canonicalProviderRotationSatisfied: true,
    providerRotationAmendmentSha256: providerRotation.amendmentSha256,
    providerRunIndex: providerRotation.nextRunIndex,
    providerJournalMutationRequiredAfterArtifactCommit: true,
    providerJournalMutatedAtReceiptWrite: false,
    providerJournalSha256,
    sourceCatalogSha256: generation.sourceCatalogSha256,
    sourceCount: agng2OwnerConsoleSources.length,
    essayCount: generation.essays.length,
    files: digests,
    researchScope: "BOUNDED_REACHABLE_PRIMARY_TEXT_CATALOG_NOT_EXHAUSTIVE_PERSEUS",
    status: generation.status,
    admitted: false,
    canonical: false,
    published: false,
    green: false,
    live: false,
  },
  null,
  2,
)}\n`;
await writeFile(path.join(runDirectory, "RUN_RECEIPT.v1.json"), receipt, {
  encoding: "utf8",
  flag: "wx",
});
digests["RUN_RECEIPT.v1.json"] = createHash("sha256").update(receipt).digest("hex");
const manifest = `${Object.entries(digests)
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([name, digest]) => `${digest}  ${name}`)
  .join("\n")}\n`;
await writeFile(path.join(runDirectory, "MANIFEST.sha256"), manifest, {
  encoding: "utf8",
  flag: "wx",
});
const completedAtUtc = new Date().toISOString();
const recordedRotation = recordCompletedGenerationRun({
  runId: generation.runId,
  provider: "xai",
  startedAtUtc,
  completedAtUtc,
  artifact: path.join(relativeRunDirectory, "WHO_AM_I_21_LOVE_ESSAYS_XAI.md"),
  registrySha256: LIBRARY_REGISTRY_SHA256,
  graphifyQueries: [],
  status: generation.status,
});
await writeFile(
  path.join(root, "GENERATIONS", "RLDLOMLAN", "agng2-owner-console-xai", "LATEST.json"),
  `${JSON.stringify(
    { relativePath: path.join(relativeRunDirectory, "GENERATION.json") },
    null,
    2,
  )}\n`,
  "utf8",
);

process.stdout.write(
  `${JSON.stringify(
    { runId: generation.runId, relativeRunDirectory, digests, providerRotation: recordedRotation },
    null,
    2,
  )}\n`,
);
