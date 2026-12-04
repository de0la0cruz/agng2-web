import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  AenLocalOperatorUnavailableError,
  projectAenOwnerControlView,
  type AenLocalOperatorClient,
} from "./aen-owner-control-server";
import {
  assertMutationRequest,
  enforceRateLimit,
  HttpError,
  jsonError,
  privateNoStore,
  readJsonBody,
} from "./http";

const commandSchema = z.object({ action: z.enum(["start", "stop"]) }).strict();

export interface AenOwnerControlRouteDependencies {
  authorize(request: NextRequest): Promise<void>;
  readonly client: AenLocalOperatorClient;
}

export function createAenOwnerControlHandlers(dependencies: AenOwnerControlRouteDependencies): {
  GET(request: NextRequest): Promise<NextResponse>;
  POST(request: NextRequest): Promise<NextResponse>;
} {
  return {
    async GET(request) {
      try {
        enforceRateLimit(request, "aen-owner-control-status", 30);
        await dependencies.authorize(request);
        const observation = await dependencies.client.status();
        return privateNoStore(
          NextResponse.json({ control: projectAenOwnerControlView(observation) }),
        );
      } catch (error) {
        return privateNoStore(jsonError(safeOperatorError(error)));
      }
    },
    async POST(request) {
      try {
        assertMutationRequest(request);
        enforceRateLimit(request, "aen-owner-control-command", 5);
        await dependencies.authorize(request);
        const command = commandSchema.parse(await readJsonBody(request, 256));
        const observation = await dependencies.client.command(command.action);
        return privateNoStore(
          NextResponse.json({ control: projectAenOwnerControlView(observation) }),
        );
      } catch (error) {
        return privateNoStore(jsonError(safeOperatorError(error)));
      }
    },
  };
}

function safeOperatorError(error: unknown): unknown {
  if (error instanceof AenLocalOperatorUnavailableError) {
    return new HttpError(
      503,
      "The local AEN operator is unavailable.",
      "aen_operator_unavailable",
      randomUUID(),
    );
  }
  return error;
}
