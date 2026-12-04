import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import type { Citation } from "@agng/shared";
import {
  annotateContextualStatus,
  detectTransitionContributions,
  modalityPolaritySchema,
  sourcePostureSchema,
} from "@agng/retrieval";

import { getDatabaseHandle, requireProductionSession } from "../../../lib/auth";
import { streamedChatResponse } from "../../../lib/chat-stream";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../lib/http";
import { mockStore, serializeCitation } from "../../../lib/mock-store";
import {
  answerProductionQuestion,
  loadLatestProductionChatFailure,
  loadLatestProductionChatResult,
  type PassageInspection,
  type SafeRetrievalOperation,
} from "../../../lib/production-retrieval";

const inputSchema = z.object({
  query: z.string().trim().min(1).max(8_000),
  regexScope: z.enum([
    "recommended_high_specificity_alternation",
    "curated_architecture_alternation",
    "defined_terms_alternation",
    "comprehensive_named_phrases_alternation",
  ]),
  categories: z.array(z.string().min(1)).max(14),
  sourcePostures: z.array(sourcePostureSchema).max(13).default([]),
  modalityPolarities: z.array(modalityPolaritySchema).max(7).default([]),
  documentIds: z.array(z.string().min(1)).min(1).max(100).optional(),
});

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = isMockMode()
      ? requireMockSession(request)
      : await requireProductionSession(request);
    if (isMockMode()) return NextResponse.json({ result: null, failure: null });
    return NextResponse.json({
      result: await loadLatestProductionChatResult(getDatabaseHandle().db, session),
      failure: await loadLatestProductionChatFailure(getDatabaseHandle().db, session),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = isMockMode()
      ? requireMockSession(request)
      : await requireProductionSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "chat", 30);
    const input = inputSchema.parse(await readJsonBody(request, 32_768));
    let operation: Promise<unknown>;
    if (isMockMode()) {
      const result = mockStore.chat(input.query);
      operation = Promise.resolve({
        ...result,
        generation: {
          model: "deterministic-mock-responses-v1",
          durationMs: 0,
          retryCount: 0,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        } satisfies SafeRetrievalOperation,
        citations: result.citations.map(serializeCitation),
        inspection: buildMockInspection(result.citations, input.regexScope),
        retrieval: {
          scope: input.regexScope,
          categories: input.categories,
          sourcePostures: input.sourcePostures,
          modalityPolarities: input.modalityPolarities,
          queryExpansionProfile: "field-modulation-v1",
          runId: "mock-retrieval-deterministic",
          cached: false,
          operation: {
            model: "deterministic-mock-retrieval-v1",
            durationMs: 0,
            retryCount: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          } satisfies SafeRetrievalOperation,
        },
      });
    } else {
      if (!input.documentIds) throw new Error("Choose exact source documents before asking.");
      operation = answerProductionQuestion(getDatabaseHandle().db, session, {
        query: input.query,
        regexScope: input.regexScope,
        categories: input.categories,
        sourcePostures: input.sourcePostures,
        modalityPolarities: input.modalityPolarities,
        documentIds: input.documentIds,
        signal: request.signal,
      });
    }
    if (request.headers.get("accept")?.includes("text/event-stream")) {
      return streamedChatResponse(operation);
    }
    return NextResponse.json(await operation);
  } catch (error) {
    return jsonError(error);
  }
}

function buildMockInspection(citations: readonly Citation[], scope: string): PassageInspection[] {
  return citations.map((citation, index) => ({
    id: citation.passageId,
    fusedRank: index + 1,
    passageHash: citation.passageHash,
    source: {
      documentId: citation.document.documentId,
      dropboxFileId: citation.document.dropboxFileId,
      dropboxRevision: citation.document.dropboxRevision,
      displayPath: citation.document.displayPath,
      sourceChecksum: citation.document.sourceChecksum,
      normalizedChecksum: citation.document.normalizedChecksum,
    },
    locator: citation.locator,
    context: citation.excerpt,
    signals: [
      {
        mode: "exact",
        rank: index + 1,
        score: 1,
        explanation: "Exact authorized mock Dropbox revision",
      },
      {
        mode: "regex",
        rank: index + 1,
        score: 0.99,
        explanation: "Canonical naming surfaces in the selected ontology scope",
      },
      {
        mode: "semantic",
        rank: index + 1,
        score: 0.96,
        explanation: "Deterministic semantic mock result inside the exact source boundary",
      },
    ],
    regexMatches: mockRegexMatches(citation, scope),
    transitionMatches: detectTransitionContributions(citation.excerpt),
    relationMatches: [],
    contextualStatus: annotateContextualStatus({ text: citation.excerpt }),
  }));
}

function mockRegexMatches(citation: Citation, scope: string): PassageInspection["regexMatches"] {
  const allMatches = [
    {
      canonicalTerm: "• AntiGod_:_NotGod •",
      surfaceForm: "• AntiGod_:_NotGod •",
      relationship: "canonical" as const,
    },
    { canonicalTerm: "• AntiGod_:_NotGod •", surfaceForm: "AG:NG", relationship: "alias" as const },
    {
      canonicalTerm: "• AntiGod_:_NotGod •",
      surfaceForm: "AntiGod_in_NotGod",
      relationship: "inflection" as const,
    },
    {
      canonicalTerm: "• AntiGod_:_NotGod •",
      surfaceForm: "Sir Aging",
      relationship: "inflection" as const,
    },
    {
      canonicalTerm: "• AntiGod_:_NotGod •",
      surfaceForm: "AG|NG",
      relationship: "inflection" as const,
    },
  ];
  return allMatches
    .filter((match) => citation.excerpt.includes(match.surfaceForm))
    .map((match) => ({
      ...match,
      category: "system_names_and_operators",
      scope,
      ambiguous: false,
      anchored: true,
      origin: "corpus_database" as const,
    }));
}
