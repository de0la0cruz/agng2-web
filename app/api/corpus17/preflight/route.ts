import { and, desc, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { loadCorpus17ReadingProtocol } from "@agng/ai";
import { dropboxConnections } from "@agng/db";
import { AUDITED_CORPUS_BOUNDARY_PROFILE, AUDITED_CORPUS_SOURCE_COUNT } from "@agng/regex-ontology";

import { getDatabaseHandle, requireProductionSession } from "../../../../lib/auth";
import {
  activateCorpus17Boundary,
  inspectCorpus17Preflight,
} from "../../../../lib/corpus17-preflight";
import {
  getProductionDropboxConfig,
  getTenantDropboxAdapter,
} from "../../../../lib/dropbox-service";
import {
  assertMutationRequest,
  enforceRateLimit,
  isMockMode,
  jsonError,
  readJsonBody,
  requireMockSession,
} from "../../../../lib/http";

const inputSchema = z.object({ sourceRoot: z.string().startsWith("/").default("/Corpus/Input") });

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "corpus17-preflight", 20);
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json(mockPreflight());
    }
    const session = await requireProductionSession(request);
    const sourceRoot = inputSchema.parse({
      sourceRoot: request.nextUrl.searchParams.get("sourceRoot") ?? "/Corpus/Input",
    }).sourceRoot;
    const { db } = getDatabaseHandle();
    const adapter = await latestDropboxAdapter(db, session.tenantId);
    return NextResponse.json(
      await inspectCorpus17Preflight({ db, tenantId: session.tenantId, sourceRoot, adapter }),
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = isMockMode()
      ? requireMockSession(request)
      : await requireProductionSession(request);
    assertMutationRequest(request);
    enforceRateLimit(request, "corpus17-activate", 5);
    const input = inputSchema.parse(await readJsonBody(request, 4_096));
    if (isMockMode()) {
      return NextResponse.json(mockPreflight());
    }
    const { db } = getDatabaseHandle();
    const adapter = await latestDropboxAdapter(db, session.tenantId);
    return NextResponse.json(
      await activateCorpus17Boundary({
        db,
        tenantId: session.tenantId,
        userId: session.userId,
        sourceRoot: input.sourceRoot,
        adapter,
      }),
    );
  } catch (error) {
    return jsonError(error);
  }
}

async function latestDropboxAdapter(
  db: ReturnType<typeof getDatabaseHandle>["db"],
  tenantId: string,
) {
  const [connection] = await db
    .select({ id: dropboxConnections.id })
    .from(dropboxConnections)
    .where(and(eq(dropboxConnections.tenantId, tenantId), eq(dropboxConnections.status, "active")))
    .orderBy(desc(dropboxConnections.updatedAt))
    .limit(1);
  if (!connection) throw new Error("Connect Dropbox before inspecting Corpus-18.");
  return getTenantDropboxAdapter({
    db,
    tenantId,
    connectionId: connection.id,
    config: getProductionDropboxConfig(),
  });
}

function mockPreflight() {
  const protocol = loadCorpus17ReadingProtocol();
  return {
    sourceRoot: "/Corpus/Input",
    expectedCount: AUDITED_CORPUS_SOURCE_COUNT,
    matchedCount: AUDITED_CORPUS_SOURCE_COUNT,
    ready: true,
    missing: [],
    ambiguous: [],
    unexpectedDirectFiles: [],
    ledger: [],
    activeBoundaryProfile: AUDITED_CORPUS_BOUNDARY_PROFILE,
    protocol: {
      id: protocol.protocol.protocol_id,
      version: protocol.protocol.version,
      sha256: protocol.checksum,
    },
    ontology: { runtimeSha256: "mock", components: [] },
  };
}
