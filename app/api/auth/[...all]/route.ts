import { NextResponse, type NextRequest } from "next/server";

import { getAuth } from "../../../../lib/auth";

export const runtime = "nodejs";

async function handle(request: NextRequest): Promise<Response> {
  if (process.env.MOCK_EXTERNAL_SERVICES !== "false") {
    return NextResponse.json(
      { error: "Production authentication is disabled in mock mode." },
      { status: 404 },
    );
  }
  return getAuth().handler(request);
}

export const GET = handle;
export const POST = handle;
