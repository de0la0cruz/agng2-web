import { describe, expect, it } from "vitest";

import type { RetrievedPassage } from "@agng/shared";

import {
  safeRetrievalErrorMessage,
  toPassageInspection,
  toSafeRetrievalOperation,
} from "./production-retrieval";

describe("chat retrieval inspection", () => {
  it("serializes passage signals, ontology matches, source identity, locator, and context", () => {
    const passage: RetrievedPassage = {
      id: "passage_inspection",
      document: {
        tenantId: "tenant_test",
        corpusRootId: "corpus_test",
        documentId: "document_test",
        dropboxFileId: "id:dropbox-test",
        dropboxRevision: "rev-test",
        displayPath: "/Sources/Ontology.md",
        sourceChecksum: "a".repeat(64),
        normalizedChecksum: "b".repeat(64),
        extension: ".md",
      },
      locator: { heading: "Canonical naming", lineStart: 12, lineEnd: 14 },
      excerpt: "AG:NG is the standard acronym.",
      excerptHash: "c".repeat(64),
      signals: [
        {
          mode: "regex",
          rank: 2,
          score: 0.91,
          explanation: "Canonical alias match",
        },
        {
          mode: "semantic",
          rank: 1,
          score: 0.88,
          explanation: "Hosted file_search result",
        },
      ],
      regexContributions: [
        {
          canonicalTerm: "• AntiGod_:_NotGod •",
          surfaceForm: "AG:NG",
          category: "system_names_and_operators",
          scope: "recommended_high_specificity_alternation",
          relationship: "alias",
          ambiguous: false,
          anchored: true,
        },
      ],
      transitionContributions: [],
      relationContributions: [],
      fusedRank: 1,
    };

    expect(toPassageInspection(passage)).toMatchObject({
      id: "passage_inspection",
      fusedRank: 1,
      passageHash: "c".repeat(64),
      source: {
        documentId: "document_test",
        dropboxFileId: "id:dropbox-test",
        dropboxRevision: "rev-test",
        displayPath: "/Sources/Ontology.md",
      },
      locator: { heading: "Canonical naming", lineStart: 12, lineEnd: 14 },
      context: "AG:NG is the standard acronym.",
      signals: [
        { mode: "regex", rank: 2, score: 0.91 },
        { mode: "semantic", rank: 1, score: 0.88 },
      ],
      regexMatches: [
        {
          canonicalTerm: "• AntiGod_:_NotGod •",
          surfaceForm: "AG:NG",
          category: "system_names_and_operators",
          relationship: "alias",
        },
      ],
    });
  });

  it("returns only bounded provider-operation metadata", () => {
    expect(
      toSafeRetrievalOperation({
        requestId: `req_${"x".repeat(300)}`,
        responseId: "resp_not_selected",
        model: `gpt-test-${"m".repeat(300)}`,
        durationMs: 42,
        retryCount: 1,
        usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
      }),
    ).toEqual({
      requestId: `req_${"x".repeat(156)}`,
      model: `gpt-test-${"m".repeat(151)}`,
      durationMs: 42,
      retryCount: 1,
      usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
    });
  });

  it("classifies retrieval failures without persisting provider, credential, or source text", () => {
    const unsafe = new Error(
      "provider rejected secret credential and echoed a private corpus passage",
    ) as Error & { status: number };
    unsafe.status = 500;

    const message = safeRetrievalErrorMessage(unsafe);
    expect(message).toBe("Retrieval failed before revision-backed evidence could be committed.");
    expect(message).not.toContain("secret credential");
    expect(message).not.toContain("private corpus passage");
    expect(
      safeRetrievalErrorMessage(Object.assign(new Error("provider details"), { status: 429 })),
    ).toBe("OpenAI rate-limited retrieval; retry after the provider window.");
  });
});
