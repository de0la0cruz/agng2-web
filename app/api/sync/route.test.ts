import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { mockStore } from "../../../lib/mock-store";
import { POST } from "./route";

const origin = new URL(process.env.APP_BASE_URL ?? "http://localhost:3000").origin;
const forgedOrigin = "http://forged.invalid";
const csrf = "sync-route-csrf";

describe("manual synchronization mutation boundary", () => {
  beforeEach(() => {
    mockStore.disconnect(true);
    mockStore.signIn();
    mockStore.connect();
    mockStore.configure({
      sourceRoots: ["/AGNG Sources"],
      outputRoot: "/AGNG Output",
      privacyAccepted: true,
    });
  });

  it("returns 401 for a missing session before reporting a CSRF error", async () => {
    const response = await POST(syncRequest({ authenticated: false }));

    expect(response.status).toBe(401);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: "Authentication required.",
    });
  });

  it("accepts two legitimate same-page synchronization actions", async () => {
    const first = await POST(syncRequest({ idempotencyKey: "same-page-sync-key-0001" }));
    const second = await POST(syncRequest({ idempotencyKey: "same-page-sync-key-0002" }));

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(mockStore.snapshot().runs.filter((run) => run.kind === "sync")).toHaveLength(2);
  });

  it("rejects missing CSRF and forged origins without creating sync work", async () => {
    const before = mockStore.snapshot().runs.length;
    const missing = await POST(syncRequest({ includeCsrfHeader: false }));
    const forged = await POST(syncRequest({ requestOrigin: forgedOrigin }));

    expect(missing.status).toBe(403);
    expect((await missing.json()) as { code: string }).toMatchObject({ code: "csrf_invalid" });
    expect(forged.status).toBe(403);
    expect((await forged.json()) as { code: string }).toMatchObject({ code: "origin_invalid" });
    expect(mockStore.snapshot().runs).toHaveLength(before);
  });
});

function syncRequest(
  options: {
    authenticated?: boolean;
    idempotencyKey?: string;
    includeCsrfHeader?: boolean;
    requestOrigin?: string;
  } = {},
): NextRequest {
  const cookies = [`agng_csrf=${csrf}`];
  if (options.authenticated !== false) cookies.unshift("agng_mock_session=authenticated");
  const headers = new Headers({
    cookie: cookies.join("; "),
    origin: options.requestOrigin ?? origin,
    "x-idempotency-key": options.idempotencyKey ?? "sync-route-idempotency-0001",
  });
  if (options.includeCsrfHeader !== false) headers.set("x-csrf-token", csrf);
  return new NextRequest(`${origin}/api/sync`, { method: "POST", headers });
}
