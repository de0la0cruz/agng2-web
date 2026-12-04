import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { mockStore } from "../../../lib/mock-store";
import { streamedChatResponse } from "../../../lib/chat-stream";
import { PHASE_7_3_ACCEPTANCE_QUERY } from "../../../lib/phase7-chat-fixture";
import { ProductionChatError } from "../../../lib/production-retrieval";
import { POST } from "./route";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const csrf = "chat-stream-test-csrf";

describe("mock grounded chat streaming", () => {
  beforeEach(() => {
    mockStore.disconnect(true);
    mockStore.signIn();
    mockStore.connect();
    mockStore.configure({
      sourceRoots: ["/AGNG Sources"],
      outputRoot: "/AGNG Output",
      privacyAccepted: true,
    });
    mockStore.sync();
  });

  it("streams visible retrieval progress before the revision-backed result", async () => {
    const response = await POST(
      new NextRequest(`${origin}/api/chat`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: `agng_mock_session=authenticated; agng_csrf=${csrf}`,
          origin,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          query: "What is the canonical system name, and which forms are only inflections?",
          regexScope: "recommended_high_specificity_alternation",
          categories: ["system_names_and_operators"],
          sourcePostures: [],
          modalityPolarities: [],
          documentIds: mockStore.snapshot().documents.map((document) => document.id),
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain("event: progress");
    expect(body).toContain("Searching exact, ontology, and semantic evidence");
    expect(body).toContain("event: result");
    expect(body).toContain("AntiGod_:_NotGod");
    expect(body.indexOf("event: progress")).toBeLessThan(body.indexOf("event: result"));
  });

  it("accepts the exact Phase 7.3 fixture as ordinary read-only Chat input", async () => {
    expect(PHASE_7_3_ACCEPTANCE_QUERY).toBe(
      "What is the canonical system rhizomic structure, and which forms are essential grammar and which are merely inflections -- provide the structure in a monograph.",
    );
    const beforeArtifacts = mockStore.snapshot().artifacts.length;
    const beforeSyntheses = mockStore.snapshot().syntheses.length;
    const response = await POST(
      new NextRequest(`${origin}/api/chat`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: `agng_mock_session=authenticated; agng_csrf=${csrf}`,
          origin,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          query: PHASE_7_3_ACCEPTANCE_QUERY,
          regexScope: "recommended_high_specificity_alternation",
          categories: ["system_names_and_operators"],
          sourcePostures: [],
          modalityPolarities: [],
          documentIds: mockStore.snapshot().documents.map((document) => document.id),
        }),
      }),
    );

    const body = await response.text();
    expect(body).toContain("event: result");
    expect(mockStore.snapshot().artifacts).toHaveLength(beforeArtifacts);
    expect(mockStore.snapshot().syntheses).toHaveLength(beforeSyntheses);
  });

  it("streams a stage-specific safe failure with run and provider request references", async () => {
    const response = streamedChatResponse(
      Promise.reject(
        new ProductionChatError({
          error: "The provider did not return a complete grounded structured answer.",
          code: "structured_output_missing",
          stage: "answer_generation",
          retryable: false,
          runId: "run-safe",
          requestId: "req-safe",
        }),
      ),
    );
    const body = await response.text();
    expect(body).toContain("event: error");
    expect(body).toContain('"stage":"answer_generation"');
    expect(body).toContain('"runId":"run-safe"');
    expect(body).toContain('"requestId":"req-safe"');
    expect(body).not.toContain("The grounded chat request failed.");
  });
});
