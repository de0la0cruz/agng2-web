import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import type { CloudControlCommandResponse } from "../../../lib/cloud-control";
import { POST as activate } from "./activate/route";
import { POST as checkQueue } from "./check-queue/route";
import { POST as publishDefinition } from "./definition/route";
import { GET, POST } from "./route";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const csrf = "cloud-control-receipt-test-csrf";
const idempotencyKey = "123e4567-e89b-42d3-a456-426614174001";

describe("owner Cloud Control response safety", () => {
  it("returns the exact queued export command receipt for the retrieval form", async () => {
    const response = await POST(
      mutationRequest("/api/cloud-control", {
        commandKind: "export_member_data",
        memberId: "123e4567-e89b-42d3-a456-426614174002",
        exportFormat: "agng-member-export-v1",
        expectedVersion: 0,
        reason: "Owner requested an exact member export",
        idempotencyKey,
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    const payload = (await response.json()) as CloudControlCommandResponse;
    expect(payload.receipt).toEqual({
      receiptVersion: "agng-local-cloud-command-receipt-v1",
      commandId: idempotencyKey,
      commandKind: "export_member_data",
      duplicate: false,
    });
  });

  it("accepts a CSRF-bound conservative uncertainty command without observed usage claims", async () => {
    const response = await POST(
      mutationRequest("/api/cloud-control", {
        commandKind: "resolve_provider_uncertainty",
        providerAuthorizationId: "123e4567-e89b-42d3-a456-426614174010",
        jobId: "123e4567-e89b-42d3-a456-426614174011",
        expectedVersion: 7,
        resolutionBasis: "conservative_maximum",
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        accountedMicrousd: null,
        resolutionEvidenceSha256: "a".repeat(64),
        reason: "Owner confirmed the full authorized maximum.",
        idempotencyKey,
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      receipt: {
        commandId: idempotencyKey,
        commandKind: "resolve_provider_uncertainty",
      },
    });
  });

  it("marks authenticated snapshots and every owner-route error private no-store", async () => {
    const snapshot = await GET(
      new NextRequest(`${origin}/api/cloud-control`, {
        headers: { cookie: "agng_mock_session=authenticated" },
      }),
    );
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get("cache-control")).toBe("private, no-store, max-age=0");

    for (const [path, route] of [
      ["/api/cloud-control", POST],
      ["/api/cloud-control/activate", activate],
      ["/api/cloud-control/check-queue", checkQueue],
      ["/api/cloud-control/definition", publishDefinition],
    ] as const) {
      const response = await route(mutationRequest(path, {}));
      expect(response.ok).toBe(false);
      expect(response.headers.get("cache-control"), path).toBe("private, no-store, max-age=0");
      expect(response.headers.get("pragma"), path).toBe("no-cache");
    }
  });
});

function mutationRequest(path: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `agng_mock_session=authenticated; agng_csrf=${csrf}`,
      origin,
      "x-csrf-token": csrf,
    },
    body: JSON.stringify(body),
  });
}
