import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";

import { parseServerEnv } from "@agng/shared";

const env = parseServerEnv(process.env);
const mutationMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const rateWindows = new Map<string, { count: number; resetAt: number }>();
let rateLimitChecks = 0;

export function isMockMode(): boolean {
  return env.MOCK_EXTERNAL_SERVICES;
}

export function assertMockMode(): void {
  if (!env.MOCK_EXTERNAL_SERVICES) throw new HttpError(404, "Mock endpoint is disabled.");
}

export function requireMockSession(request: NextRequest): { tenantId: string; userId: string } {
  assertMockMode();
  if (request.cookies.get("agng_mock_session")?.value !== "authenticated") {
    throw new HttpError(401, "Authentication required.");
  }
  return { tenantId: "tenant_demo", userId: "user_demo" };
}

export function assertMutationRequest(request: NextRequest): void {
  if (!mutationMethods.has(request.method)) return;
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(env.APP_BASE_URL).origin;
  if (origin !== expectedOrigin) {
    throw new HttpError(403, "Origin validation failed.", "origin_invalid", randomUUID());
  }
  const cookieToken = request.cookies.get("agng_csrf")?.value;
  const headerToken = request.headers.get("x-csrf-token");
  if (!cookieToken || !headerToken || !safeEqual(cookieToken, headerToken)) {
    throw new HttpError(403, "CSRF validation failed.", "csrf_invalid", randomUUID());
  }
}

export function enforceRateLimit(request: NextRequest, action: string, limit: number): void {
  const now = Date.now();
  rateLimitChecks += 1;
  if (rateLimitChecks % 128 === 0) {
    for (const [key, window] of rateWindows) {
      if (window.resetAt <= now) rateWindows.delete(key);
    }
  }
  if (rateWindows.size >= 10_000) {
    const oldestKey = rateWindows.keys().next().value;
    if (oldestKey !== undefined) rateWindows.delete(oldestKey);
  }
  const candidate = env.TRUST_PROXY_HEADERS ? request.headers.get("x-real-ip") : null;
  const client = candidate && /^[0-9a-f:.]{1,64}$/iu.test(candidate) ? candidate : "local";
  const key = `${action}:${client}`;
  const current = rateWindows.get(key);
  if (!current || current.resetAt <= now) {
    rateWindows.set(key, { count: 1, resetAt: now + 60_000 });
    return;
  }
  current.count += 1;
  if (current.count > limit) throw new HttpError(429, "Rate limit exceeded. Retry shortly.");
}

export async function readJsonBody(request: NextRequest, maxBytes: number): Promise<unknown> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error("JSON body limit must be a positive safe integer.");
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const bytes = Number(declaredLength);
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      throw new HttpError(400, "Content-Length is invalid.");
    }
    if (bytes > maxBytes) throw new HttpError(413, "Request body is too large.");
  }
  if (request.body === null) throw new HttpError(400, "A JSON request body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel("request body limit exceeded");
      throw new HttpError(413, "Request body is too large.");
    }
    chunks.push(result.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
  } catch {
    throw new HttpError(400, "Request body must be valid UTF-8 JSON.");
  }
}

export function csrfToken(): string {
  return randomBytes(24).toString("base64url");
}

export function jsonError(error: unknown): NextResponse {
  if (error instanceof HttpError) {
    return NextResponse.json(
      {
        error: error.message,
        ...(error.code ? { code: error.code, requestId: error.requestId } : {}),
      },
      {
        status: error.status,
        ...(error.requestId ? { headers: { "x-request-id": error.requestId } } : {}),
      },
    );
  }
  if (error instanceof Error && "expose" in error && error.expose === true && "status" in error) {
    const status = (error as { status?: unknown }).status;
    return NextResponse.json(
      { error: error.message },
      { status: typeof status === "number" && status >= 400 && status <= 599 ? status : 500 },
    );
  }
  if (error instanceof Error && error.name === "AuthenticationError") {
    const requestId = randomUUID();
    return NextResponse.json(
      { error: error.message, code: "authentication_required", requestId },
      { status: 401, headers: { "x-request-id": requestId } },
    );
  }
  if (error instanceof Error && error.name === "AuthorizationError") {
    return NextResponse.json({ error: error.message }, { status: 403 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json({ error: "Request validation failed." }, { status: 400 });
  }
  return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
}

/** Owner-sensitive station responses must never rely on framework/CDN cache inference. */
export function privateNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.append("Vary", "Cookie");
  return response;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
