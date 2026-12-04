import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { assertMutationRequest, jsonError, readJsonBody } from "./http";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const forgedOrigin = "http://forged.invalid";

describe("HTTP boundaries", () => {
  it("parses a bounded UTF-8 JSON body", async () => {
    const request = new NextRequest("http://localhost/api/example", {
      method: "POST",
      body: JSON.stringify({ value: "AG:NG" }),
      headers: { "content-type": "application/json" },
    });

    await expect(readJsonBody(request, 1_024)).resolves.toEqual({ value: "AG:NG" });
  });

  it("rejects a declared or streamed oversized body", async () => {
    const declared = new NextRequest("http://localhost/api/example", {
      method: "POST",
      body: "123456789",
      headers: { "content-length": "9" },
    });
    await expect(readJsonBody(declared, 8)).rejects.toMatchObject({ status: 413 });

    const streamed = new NextRequest("http://localhost/api/example", {
      method: "POST",
      body: "123456789",
    });
    await expect(readJsonBody(streamed, 8)).rejects.toMatchObject({ status: 413 });
  });

  it("does not disclose unexpected internal error messages", async () => {
    const response = jsonError(new Error("postgres password appeared in an internal failure"));
    await expect(response.json()).resolves.toEqual({
      error: "The request could not be completed.",
    });
    expect(response.status).toBe(500);

    const providerError = Object.assign(new Error("provider diagnostic contained a credential"), {
      status: 429,
    });
    const providerResponse = jsonError(providerError);
    await expect(providerResponse.json()).resolves.toEqual({
      error: "The request could not be completed.",
    });
    expect(providerResponse.status).toBe(500);
  });

  it("returns sanitized origin and CSRF reason codes with correlated request IDs", async () => {
    const wrongOrigin = new NextRequest(`${origin}/api/sync`, {
      method: "POST",
      headers: { origin: forgedOrigin },
    });
    const missingToken = new NextRequest(`${origin}/api/sync`, {
      method: "POST",
      headers: { origin },
    });

    for (const [request, code] of [
      [wrongOrigin, "origin_invalid"],
      [missingToken, "csrf_invalid"],
    ] as const) {
      let caught: unknown;
      try {
        assertMutationRequest(request);
      } catch (error) {
        caught = error;
      }
      const response = jsonError(caught);
      const body = (await response.json()) as {
        error: string;
        code: string;
        requestId: string;
      };
      expect(response.status).toBe(403);
      expect(body.code).toBe(code);
      expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(response.headers.get("x-request-id")).toBe(body.requestId);
      expect(JSON.stringify(body)).not.toContain("agng_csrf");
    }
  });

  it("accepts the exact canonical origin and matching double-submit token", () => {
    const request = new NextRequest(`${origin}/api/sync`, {
      method: "POST",
      headers: {
        cookie: "agng_csrf=test-csrf-token",
        origin,
        "x-csrf-token": "test-csrf-token",
      },
    });

    expect(() => assertMutationRequest(request)).not.toThrow();
  });
});
