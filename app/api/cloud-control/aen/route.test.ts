import { readFile } from "node:fs/promises";

import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import type { AenLocalOperatorClient } from "../../../../lib/aen-owner-control-server";
import { createUnavailableAenLocalOperatorClient } from "../../../../lib/aen-owner-control-server";
import { createAenOwnerControlHandlers } from "../../../../lib/aen-owner-control-route";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const csrf = "aen-owner-control-test-csrf";

describe("owner-only local AEN control route", () => {
  it("requires owner authorization before any operator observation", async () => {
    const denied = new Error("Owner access is required.");
    denied.name = "AuthorizationError";
    const client = clientMock();
    const handlers = createAenOwnerControlHandlers({
      authorize: async () => Promise.reject(denied),
      client,
    });

    const response = await handlers.GET(new NextRequest(`${origin}/api/cloud-control/aen`));

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(client.status).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  });

  it("rejects forged origin and missing CSRF before authorization or commands", async () => {
    const authorize = vi.fn(async () => undefined);
    const client = clientMock();
    const handlers = createAenOwnerControlHandlers({ authorize, client });

    const forged = await handlers.POST(
      mutationRequest({ action: "start" }, { origin: "https://forged.invalid" }),
    );
    const missingCsrf = await handlers.POST(
      new NextRequest(`${origin}/api/cloud-control/aen`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ action: "start" }),
      }),
    );

    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ code: "origin_invalid" });
    expect(missingCsrf.status).toBe(403);
    expect(await missingCsrf.json()).toMatchObject({ code: "csrf_invalid" });
    expect(authorize).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  });

  it("accepts only a strict start or stop command after authorization", async () => {
    const client = clientMock();
    const handlers = createAenOwnerControlHandlers({
      authorize: async () => undefined,
      client,
    });

    const response = await handlers.POST(
      mutationRequest({ action: "start", runtimePath: "/hostile/browser/path" }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Request validation failed." });
    expect(client.command).not.toHaveBeenCalled();
  });

  it("projects only static safe fields from an operator response", async () => {
    const client = clientMock({
      lifecycle: "RUNNING",
      startPermitted: false,
      stopPermitted: true,
      pid: 777,
      runtimePath: "/private/aen/runtime",
      key: "operator-key-material",
      receipt: "operator-receipt-body",
    });
    const handlers = createAenOwnerControlHandlers({
      authorize: async () => undefined,
      client,
    });

    const response = await handlers.POST(mutationRequest({ action: "start" }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(payload).toEqual({
      control: {
        viewVersion: "agng-aen-owner-control-view-v1",
        availability: "available",
        lifecycle: "running",
        canStart: false,
        canStop: true,
        summary: "Local AEN devnet is running under the owner operator.",
      },
    });
    expect(JSON.stringify(payload)).not.toMatch(/777|private\/aen|operator-key|receipt/u);
    expect(client.command).toHaveBeenCalledWith("start");
  });

  it("fails closed without an operator and sanitizes unexpected operator errors", async () => {
    const unavailable = createAenOwnerControlHandlers({
      authorize: async () => undefined,
      client: createUnavailableAenLocalOperatorClient(),
    });
    const status = await unavailable.GET(new NextRequest(`${origin}/api/cloud-control/aen`));
    const command = await unavailable.POST(mutationRequest({ action: "stop" }));

    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toMatchObject({
      control: { availability: "unavailable", canStart: false, canStop: false },
    });
    expect(command.status).toBe(503);
    const unavailablePayload = await command.json();
    expect(unavailablePayload).toMatchObject({
      error: "The local AEN operator is unavailable.",
      code: "aen_operator_unavailable",
    });
    expect(unavailablePayload.requestId).toMatch(/^[0-9a-f-]{36}$/u);

    const hostile = createAenOwnerControlHandlers({
      authorize: async () => undefined,
      client: {
        status: async () => null,
        command: async () => {
          throw new Error("secret key and /private/operator/socket");
        },
      },
    });
    const failed = await hostile.POST(mutationRequest({ action: "start" }));
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toEqual({
      error: "The request could not be completed.",
    });
  });

  it("wires production handlers to live sessions and rejects mock sessions", async () => {
    const source = await readFile(new URL("./route.ts", import.meta.url), "utf8");

    expect(source).toContain("requireProductionSession(request)");
    expect(source).toContain("requireWorkspaceOwner");
    expect(source).toContain("isMockMode()");
    expect(source).not.toContain("requireMockSession");
    expect(source).not.toContain("process.env");
  });
});

function mutationRequest(
  body: Record<string, unknown>,
  overrides: { origin?: string } = {},
): NextRequest {
  return new NextRequest(`${origin}/api/cloud-control/aen`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `agng_csrf=${csrf}`,
      origin: overrides.origin ?? origin,
      "x-csrf-token": csrf,
    },
    body: JSON.stringify(body),
  });
}

function clientMock(
  observation: Record<string, unknown> = {
    lifecycle: "STOPPED",
    startPermitted: true,
    stopPermitted: false,
  },
): AenLocalOperatorClient & {
  status: ReturnType<typeof vi.fn>;
  command: ReturnType<typeof vi.fn>;
} {
  return {
    status: vi.fn(async () => observation as never),
    command: vi.fn(async () => observation as never),
  };
}
