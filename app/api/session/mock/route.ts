import { NextResponse, type NextRequest } from "next/server";

import {
  csrfToken,
  enforceRateLimit,
  assertMockMode,
  assertMutationRequest,
  jsonError,
} from "../../../../lib/http";
import { mockStore } from "../../../../lib/mock-store";

export async function GET(): Promise<NextResponse> {
  try {
    assertMockMode();
    const response = NextResponse.json({ enabled: true });
    response.cookies.set("agng_csrf", csrfToken(), {
      httpOnly: false,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
    return response;
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertMockMode();
    enforceRateLimit(request, "mock-sign-in", 10);
    assertMutationRequest(request);
    mockStore.signIn();
    const response = NextResponse.json({ authenticated: true });
    response.cookies.set("agng_mock_session", "authenticated", {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
    return response;
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  try {
    assertMockMode();
    assertMutationRequest(request);
    const response = NextResponse.json({ authenticated: false });
    response.cookies.set("agng_mock_session", "", {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
