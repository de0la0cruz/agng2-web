import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  LIBRARY_REGISTRY_SHA256,
  loadProviderRotationState,
  recordCompletedGenerationRun,
} from "@agng/regex-ontology";

import {
  AGNG2_OWNER_CONSOLE_KEY,
  AGNG2_OWNER_CONSOLE_QUERY,
  agng2EssayTopics,
  agng2OwnerConsoleSources,
} from "../../../../lib/agng2-owner-console-definition";
import {
  generateOwnerConsoleEssays,
  generateOwnerConsoleXaiEssays,
  loadLatestOwnerConsoleGeneration,
  ownerConsoleSourceCatalogSha256,
  persistOwnerConsoleApiGeneration,
} from "../../../../lib/agng2-owner-console-server";
import { requireProductionSession } from "../../../../lib/auth";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  privateNoStore,
  readJsonBody,
  requireMockSession,
} from "../../../../lib/http";

const requestSchema = z.object({ query: z.string().trim().min(1).max(500) });

async function requireOwnerSession(request: NextRequest): Promise<void> {
  if (isMockMode()) {
    requireMockSession(request);
  } else {
    await requireProductionSession(request);
  }
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireOwnerSession(request);
    return privateNoStore(
      NextResponse.json({
        consoleKey: AGNG2_OWNER_CONSOLE_KEY,
        defaultQuery: AGNG2_OWNER_CONSOLE_QUERY,
        topics: agng2EssayTopics,
        sources: agng2OwnerConsoleSources,
        sourceCatalogSha256: ownerConsoleSourceCatalogSha256(),
        providerRotation: loadProviderRotationState(),
        latest: await loadLatestOwnerConsoleGeneration(),
      }),
    );
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMutationRequest(request);
    enforceRateLimit(request, "agng2-owner-console-play", 2);
    await requireOwnerSession(request);
    const input = requestSchema.parse(await readJsonBody(request, 2_048));
    const providerRotation = loadProviderRotationState();
    if (providerRotation.nextProvider === "claude") {
      throw new Error(
        `EDC-02 run ${providerRotation.nextRunIndex} requires Anthropic Claude. Complete and journal the Claude run before using this Codex/xAI endpoint.`,
      );
    }
    const idempotencyKey = z
      .string()
      .min(16)
      .max(300)
      .regex(/^[A-Za-z0-9._:-]+$/u)
      .parse(request.headers.get("x-idempotency-key"));
    const startedAtUtc = new Date().toISOString();
    const generation =
      providerRotation.nextProvider === "xai"
        ? await generateOwnerConsoleXaiEssays(input.query, {
            signal: request.signal,
            idempotencyKey,
          })
        : await generateOwnerConsoleEssays(input.query, {
            signal: request.signal,
            idempotencyKey,
          });
    const artifact = await persistOwnerConsoleApiGeneration(generation);
    recordCompletedGenerationRun({
      runId: generation.runId,
      provider: generation.provider,
      startedAtUtc,
      completedAtUtc: new Date().toISOString(),
      artifact,
      registrySha256: LIBRARY_REGISTRY_SHA256,
      graphifyQueries: [],
      status: generation.status,
    });
    return privateNoStore(NextResponse.json(generation));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
