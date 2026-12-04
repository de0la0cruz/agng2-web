import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { mockStore, type MockRun } from "../../../../../lib/mock-store";
import { POST } from "./route";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const csrf = "retry-route-test-csrf";

describe("mock run retry route", () => {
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

  it("requires an authenticated session", async () => {
    const completedSync = mockStore.snapshot().runs[0];
    expect(completedSync).toBeDefined();

    const response = await retryRequest(completedSync?.id ?? "missing", false);

    expect(response.status).toBe(401);
  });

  it("requires same-origin CSRF validation", async () => {
    const completedSync = mockStore.snapshot().runs[0];
    const request = new NextRequest(`${origin}/api/runs/${completedSync?.id ?? "missing"}/retry`, {
      method: "POST",
      headers: { cookie: "agng_mock_session=authenticated", origin },
    });

    const response = await POST(request, {
      params: Promise.resolve({ id: completedSync?.id ?? "missing" }),
    });

    expect(response.status).toBe(403);
  });

  it("rejects terminal runs outside the durable retry boundary", async () => {
    const completedSync = mockStore.snapshot().runs[0];
    expect(completedSync?.status).toBe("completed");

    const response = await retryRequest(completedSync?.id ?? "missing");
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(409);
    expect(body.error).toContain("failed or cancelled sync and synthesis");
  });

  it("clones a cancelled synthesis as a new approval-gated retry", async () => {
    const original = mockStore.createSynthesis({
      recipe: "synthetic_architecture",
      goal: "Preserve the canonical naming hierarchy.",
      outline: "Canonical operators",
      regexScope: "recommended_high_specificity_alternation",
      categories: [],
    });
    mockStore.cancelRun(original.id);

    const response = await retryRequest(original.id);
    const body = (await response.json()) as { runs: MockRun[]; retriedRunId: string };

    expect(response.status).toBe(202);
    expect(body.retriedRunId).not.toBe(original.id);
    expect(body.runs.find((run) => run.id === body.retriedRunId)).toMatchObject({
      kind: "synthesis",
      status: "awaiting_approval",
      sourceCount: 3,
      retryOfRunId: original.id,
    });
    expect(body.runs.find((run) => run.id === body.retriedRunId)?.completedAt).toBeUndefined();
    expect(body.runs.find((run) => run.id === original.id)?.status).toBe("cancelled");
    expect(mockStore.snapshot().syntheses[0]).toMatchObject({
      id: body.retriedRunId,
      status: "awaiting_approval",
    });

    const repeatedResponse = await retryRequest(original.id);
    const repeatedBody = (await repeatedResponse.json()) as {
      runs: MockRun[];
      retriedRunId: string;
    };
    expect(repeatedBody.retriedRunId).toBe(body.retriedRunId);
    expect(repeatedBody.runs.filter((run) => run.retryOfRunId === original.id)).toHaveLength(1);
  });
});

async function retryRequest(id: string, authenticated = true): Promise<Response> {
  const cookies = [`agng_csrf=${csrf}`];
  if (authenticated) cookies.unshift("agng_mock_session=authenticated");
  const request = new NextRequest(`${origin}/api/runs/${id}/retry`, {
    method: "POST",
    headers: {
      cookie: cookies.join("; "),
      origin,
      "x-csrf-token": csrf,
    },
  });
  return POST(request, { params: Promise.resolve({ id }) });
}
