import { NextResponse } from "next/server";

import { toSafeGroundedChatFailure } from "./production-retrieval";

export function streamedChatResponse(operation: Promise<unknown>): NextResponse {
  const encoder = new TextEncoder();
  const frame = (event: "progress" | "result" | "error", data: unknown): Uint8Array =>
    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        frame("progress", {
          message: "Searching exact, ontology, and semantic evidence…",
        }),
      );
      void operation.then(
        (result) => {
          controller.enqueue(frame("result", result));
          controller.close();
        },
        (error) => {
          controller.enqueue(frame("error", toSafeGroundedChatFailure(error)));
          controller.close();
        },
      );
    },
  });
  return new NextResponse(stream, {
    headers: {
      "cache-control": "no-cache, no-transform",
      "content-type": "text/event-stream; charset=utf-8",
      "x-accel-buffering": "no",
    },
  });
}
