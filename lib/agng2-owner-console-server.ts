import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import {
  createOpenAICompatibleChatStructuredResponse,
  createOpenAIStructuredResponse,
} from "@agng/ai";
import { parseServerEnv } from "@agng/shared";
import { assertGenerationProviderTurn } from "@agng/regex-ontology";

import {
  AGNG2_OWNER_CONSOLE_KEY,
  AGNG2_OWNER_CONSOLE_QUERY,
  agng2EssayTopics,
  agng2OwnerConsoleSources,
  ownerConsoleProviderDraftSchema,
  sourceCatalogPayload,
  validateOwnerConsoleGeneration,
  type OwnerConsoleGeneration,
} from "./agng2-owner-console-definition";

const querySchema = z.string().trim().min(1).max(500);

const OWNER_CONSOLE_INSTRUCTIONS = `
You are playing AGNG2 as a source-disciplined literary-philosophical synthesizer for the private Owner Console.

Use the exact axiomatic name • AntiGod_:_NotGod •. AG:NG is its acronym. Do not substitute another spelling.

Produce exactly twenty-one linked essays answering the bounded query. Each essay is an original interpretation, not a report of settled truth. Keep lexical occurrence, contextual source posture, and truth-neutral analysis separate. Treat the CERG item as a noncanonical owner-review derivative, catalog records as navigation evidence, and primary texts as historically situated sources rather than present-day authority.

Do not invent quotations, line numbers, passages, URLs, source ids, editions, historical influence, consensus, or translations. Paraphrase cautiously from durable general features named in the catalog. Use only supplied source ids. Do not claim that sources agree merely because this prompt places them together.

Historical texts about wives, husbands, household rule, slavery, sex, class, citizenship, or gender contain asymmetries and exclusions. Identify rather than endorse them. "Husbandry" must be tested as cultivation and stewardship, never used to naturalize domination. Love never establishes another person's consent, intention, participation, possession, diagnosis, or hidden state.

Keep economics, politics, freedom, responsibility, marriage, affection, desire, and alterity in reciprocal tension. Preserve the Other as irreducible to the narrator's evidence. No clinical, legal, financial, supernatural, or biographical advice. End as an owner-review generation that is NON_CANONICAL, NOT_GREEN, and NOT_LIVE.
`.trim();

export function ownerConsoleSourceCatalogSha256(): string {
  return createHash("sha256").update(sourceCatalogPayload()).digest("hex");
}

export function resolveAgngRepositoryRoot(): string {
  return process.cwd().endsWith(`${path.sep}apps${path.sep}web`)
    ? path.resolve(process.cwd(), "../..")
    : process.cwd();
}

export async function persistOwnerConsoleApiGeneration(
  generation: OwnerConsoleGeneration,
): Promise<string> {
  const root = resolveAgngRepositoryRoot();
  const relativePath = path.join(
    "GENERATIONS",
    "RLDLOMLAN",
    "agng2-owner-console-api",
    generation.runId,
    "GENERATION.json",
  );
  const destination = path.join(root, relativePath);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(generation, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
  return relativePath;
}

export async function loadLatestOwnerConsoleGeneration(): Promise<OwnerConsoleGeneration | null> {
  try {
    const root = resolveAgngRepositoryRoot();
    const pointerPath = path.join(
      root,
      "GENERATIONS",
      "RLDLOMLAN",
      "agng2-owner-console",
      "LATEST.json",
    );
    const pointer = z
      .object({ relativePath: z.string().min(1).max(1_000) })
      .parse(JSON.parse(await readFile(pointerPath, "utf8")));
    const generationPath = path.resolve(root, pointer.relativePath);
    if (!generationPath.startsWith(`${root}${path.sep}`)) {
      throw new Error("Latest owner-console pointer escapes the repository root.");
    }
    const value: unknown = JSON.parse(await readFile(generationPath, "utf8"));
    const savedQuery = z.object({ query: querySchema }).parse(value).query;
    return validateOwnerConsoleGeneration(value, savedQuery);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function loadBoundCergArtifact(): Promise<string> {
  const root = resolveAgngRepositoryRoot();
  return readFile(
    path.join(
      root,
      "GENERATIONS",
      "RLDLOMLAN",
      "registry-regular-exchange",
      "cerg-unfinished-common-20261013T111322Z",
      "GENERATION.txt",
    ),
    "utf8",
  );
}

export function buildOwnerConsolePrompt(query: string): string {
  const parsedQuery = querySchema.parse(query);
  return [
    `Console key: ${AGNG2_OWNER_CONSOLE_KEY}`,
    `Query: ${JSON.stringify(parsedQuery)}`,
    "Required essay sequence:",
    JSON.stringify(agng2EssayTopics),
    "Authorized source catalog:",
    JSON.stringify(agng2OwnerConsoleSources),
    "Each body should be 500–800 words of coherent prose. Use at least two authorized source ids per essay, including Greek material in at least fifteen essays, French material in at least six, German material in at least six, and CERG-01 in at least seven. Put disagreements and historical limits in the tensions array. Return structured output only.",
  ].join("\n\n");
}

export async function generateOwnerConsoleEssays(
  query = AGNG2_OWNER_CONSOLE_QUERY,
  options: { signal?: AbortSignal; idempotencyKey?: string } = {},
): Promise<OwnerConsoleGeneration> {
  const parsedQuery = querySchema.parse(query);
  assertGenerationProviderTurn("openai");
  const env = parseServerEnv(process.env);
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required for AGNG2 play.");
  const response = await createOpenAIStructuredResponse({
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL,
    instructions: OWNER_CONSOLE_INSTRUCTIONS,
    input: buildOwnerConsolePrompt(parsedQuery),
    schema: ownerConsoleProviderDraftSchema,
    schemaName: "agng2_love_essays",
    maxOutputTokens: 64_000,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
  });
  return validateOwnerConsoleGeneration(
    {
      ...response.value,
      schema: "agng2-owner-console-generation-v1",
      consoleKey: AGNG2_OWNER_CONSOLE_KEY,
      runId: `agng2-who-am-i-${new Date().toISOString().replaceAll(/[-:.]/gu, "").replace("Z", "Z")}-${randomUUID().slice(0, 8)}`,
      generatedAt: new Date().toISOString(),
      query: parsedQuery,
      provider: "openai",
      model: response.model,
      responseId: response.responseId,
      sourceCatalogSha256: ownerConsoleSourceCatalogSha256(),
      status: "NON_CANONICAL_OWNER_REVIEW_GENERATION",
      green: false,
      live: false,
    },
    parsedQuery,
  );
}

export async function generateOwnerConsoleXaiEssays(
  query = AGNG2_OWNER_CONSOLE_QUERY,
  options: { signal?: AbortSignal; idempotencyKey?: string } = {},
): Promise<OwnerConsoleGeneration> {
  const parsedQuery = querySchema.parse(query);
  assertGenerationProviderTurn("xai");
  const apiKey = z.string().trim().min(1).parse(process.env.XAI_API_KEY);
  const baseURL = z
    .string()
    .url()
    .parse(process.env.XAI_API_BASE ?? "https://api.x.ai/v1");
  const model = z
    .string()
    .trim()
    .min(1)
    .parse(process.env.XAI_MODEL ?? "grok-3");
  const response = await createOpenAICompatibleChatStructuredResponse({
    apiKey,
    baseURL,
    model,
    instructions: OWNER_CONSOLE_INSTRUCTIONS,
    input: buildOwnerConsolePrompt(parsedQuery),
    schema: ownerConsoleProviderDraftSchema,
    schemaName: "agng2_xai_love_essays",
    maxOutputTokens: 64_000,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
  });
  return validateOwnerConsoleGeneration(
    {
      ...response.value,
      schema: "agng2-owner-console-generation-v1",
      consoleKey: AGNG2_OWNER_CONSOLE_KEY,
      runId: `agng2-xai-who-am-i-${new Date().toISOString().replaceAll(/[-:.]/gu, "").replace("Z", "Z")}-${randomUUID().slice(0, 8)}`,
      generatedAt: new Date().toISOString(),
      query: parsedQuery,
      provider: "xai",
      model: response.model,
      responseId: response.responseId,
      sourceCatalogSha256: ownerConsoleSourceCatalogSha256(),
      status: "NON_CANONICAL_OWNER_REVIEW_GENERATION",
      green: false,
      live: false,
    },
    parsedQuery,
  );
}
